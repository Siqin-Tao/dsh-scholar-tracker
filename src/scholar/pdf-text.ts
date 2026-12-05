import { spawn } from 'node:child_process'
import { extractText, getDocumentProxy } from 'unpdf'

const PDF_MAGIC = '%PDF-'
const MAX_PAGES = 600
const MAX_RAW_CHARS = 8_000_000
const DEFAULT_CAP = 48_000

export interface PdfExtraction {
  pages: string[]
  totalPages: number
  method: 'pdfjs' | 'pdftotext' | 'pymupdf'
}

function run(command: string, args: string[], input: Buffer, signal?: AbortSignal, timeoutMs = 60_000): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const chunks: Buffer[] = []
    let stderr = ''
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(new Error(`${command} timed out`))
    }, timeoutMs)
    timer.unref?.()
    const onAbort = () => { child.kill('SIGKILL'); finish(new Error('PDF text extraction was aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', chunk => chunks.push(Buffer.from(chunk)))
    child.stderr.on('data', chunk => { if (stderr.length < 20_000) stderr += String(chunk) })
    child.on('error', error => finish(error))
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code, stdout: Buffer.concat(chunks), stderr })
    })
    child.stdin.on('error', () => { /* the child may exit before reading all input */ })
    child.stdin.end(input)
  })
}

function pagesFromRaw(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\f').map(page => page.replace(/[ \t]+$/gm, '').trim()).filter(Boolean)
}

/** pdfjs (bundled, no system dependency) with honest pdftotext/PyMuPDF fallbacks. */
export async function extractPdfText(bytes: Uint8Array, signal?: AbortSignal): Promise<PdfExtraction> {
  if (!bytes.length) throw new Error('PDF 文件为空')
  if (bytes.length > 25 * 1024 * 1024) throw new Error('PDF 超过 25 MiB 上限')
  const head = Buffer.from(bytes.subarray(0, 5)).toString('latin1')
  if (head !== PDF_MAGIC) throw new Error('这不是有效的 PDF 文件（缺少 %PDF- 文件头）')
  const failures: string[] = []
  try {
    const pdf: any = await getDocumentProxy(new Uint8Array(bytes))
    const { totalPages, text } = await extractText(pdf, { mergePages: false })
    const pages = (Array.isArray(text) ? text : [String(text ?? '')]).map(page => String(page ?? '').replace(/\r\n?/g, '\n').trim())
    const joined = pages.join('').trim()
    if (joined.length >= 80) return { pages: pages.slice(0, MAX_PAGES), totalPages: Number(totalPages) || pages.length, method: 'pdfjs' }
    failures.push('pdfjs 未提取到可用文字')
  } catch (error) {
    failures.push('pdfjs: ' + (error instanceof Error ? error.message : String(error)))
  }
  try {
    const { code, stdout, stderr } = await run('pdftotext', ['-layout', '-enc', 'UTF-8', '-', '-'], Buffer.from(bytes), signal)
    const text = stdout.toString('utf8')
    if (code === 0 && text.trim().length >= 80) return { pages: pagesFromRaw(text).slice(0, MAX_PAGES), totalPages: pagesFromRaw(text).length, method: 'pdftotext' }
    failures.push('pdftotext: ' + (stderr.trim() || `退出码 ${code}`))
  } catch (error) {
    failures.push('pdftotext: ' + (error instanceof Error ? error.message : String(error)))
  }
  const script = [
    'import sys',
    'try:',
    '    import fitz',
    'except Exception as exc:',
    "    sys.stderr.write('no pymupdf: %s' % exc); sys.exit(3)",
    'data = sys.stdin.buffer.read()',
    'doc = fitz.open(stream=data, filetype="pdf")',
    'pages = [page.get_text("text") for page in doc]',
    'sys.stdout.write("\\f".join(pages))',
  ].join('\n')
  try {
    const { code, stdout, stderr } = await run('python3', ['-c', script], Buffer.from(bytes), signal)
    const text = stdout.toString('utf8')
    if (code === 0 && text.trim().length >= 80) return { pages: pagesFromRaw(text).slice(0, MAX_PAGES), totalPages: pagesFromRaw(text).length, method: 'pymupdf' }
    failures.push('pymupdf: ' + (stderr.trim() || `退出码 ${code}`))
  } catch (error) {
    failures.push('pymupdf: ' + (error instanceof Error ? error.message : String(error)))
  }
  throw new Error('无法从 PDF 提取文字。已尝试 pdfjs / pdftotext / PyMuPDF：' + failures.join('；') +
    '。若为扫描版 PDF，需要先做 OCR；也可以安装 poppler(pdftotext) 或 pymupdf 后重试。')
}

const PAGE_NUMBER = /^(?:page\s*)?[-–—]?\s*\d{1,4}\s*(?:of\s*\d{1,4})?[-–—]?$/i
const BOILERPLATE = [
  /^downloaded from\s+https?:\/\//i,
  /^this article is protected by copyright\.?/i,
  /^all rights reserved\.?$/i,
  /^terms of use:?\s*https?:\/\//i,
  /^licen[cs]ed under\s+(?:a\s+)?creative commons/i,
  /^https?:\/\/(?:www\.)?(?:doi\.org|orcid\.org)\//i,
  /^crossref\s+funding/i,
]

function normalizeLine(line: string): string {
  return line.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

/** Remove repeated page chrome and page numbers before any model-facing truncation. */
export function cleanPdfPages(pages: string[]): string[] {
  const pageCount = pages.length
  const edges = new Map<string, number>()
  for (const page of pages) {
    const lines = page.split('\n').map(normalizeLine)
    for (const line of [...lines.slice(0, 3), ...lines.slice(-3)]) {
      if (!line || line.length > 160) continue
      const key = line.toLocaleLowerCase()
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  const threshold = Math.max(3, Math.ceil(pageCount * 0.5))
  const repeated = new Set([...edges].filter(([, count]) => count >= threshold).map(([line]) => line))
  return pages.map(page => page.split('\n').map(normalizeLine).filter(line => {
    if (!line) return false
    if (PAGE_NUMBER.test(line)) return false
    if (BOILERPLATE.some(pattern => pattern.test(line))) return false
    if (repeated.has(line.toLocaleLowerCase())) return false
    return true
  }).join('\n')).filter(Boolean)
}

const REFERENCES_HEADING = /^(?:\d+[.)]?\s*)?(?:references?|bibliography|literature cited|参考文献)\s*:?$/i

/** Drop the trailing reference list; it is long, citation-heavy and low evidence. */
export function stripReferenceList(text: string): string {
  const lines = text.split('\n')
  let cut = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (!REFERENCES_HEADING.test(normalizeLine(lines[index]))) continue
    // Only a heading below the midpoint can be the trailing bibliography.
    if (index >= lines.length * 0.5) cut = Math.max(cut, index)
  }
  if (cut < 0) return text
  return lines.slice(0, cut).join('\n').trim()
}

type CanonicalSection = 'abstract' | 'results' | 'methods' | 'discussion' | 'introduction' | 'other'

const SECTION_PATTERNS: Array<[CanonicalSection, RegExp]> = [
  ['abstract', /^(?:\d+[.)]?\s*)?(?:abstract|summary|摘要)\s*:?$/i],
  ['results', /^(?:\d+(?:\.\d+)*[.)]?\s*)?(?:results?|findings|结果)\s*:?$/i],
  ['methods', /^(?:\d+(?:\.\d+)*[.)]?\s*)?(?:materials? and methods?|methods?|methodology|experimental(?: procedures?| section| methods?)?|star\s*methods|方法|实验方法)\s*:?$/i],
  ['discussion', /^(?:\d+(?:\.\d+)*[.)]?\s*)?(?:discussion|conclusions?|limitations|讨论|结论)\s*:?$/i],
  ['introduction', /^(?:\d+[.)]?\s*)?(?:introduction|background|引言|背景)\s*:?$/i],
]

function sectionOf(line: string): CanonicalSection | undefined {
  const text = normalizeLine(line)
  if (!text || text.length > 90) return undefined
  for (const [section, pattern] of SECTION_PATTERNS) if (pattern.test(text)) return section
  return undefined
}

function splitSections(text: string): Array<{ section: CanonicalSection; text: string }> {
  const lines = text.split('\n')
  const output: Array<{ section: CanonicalSection; text: string[]; heading: string }> = []
  let current: { section: CanonicalSection; text: string[]; heading: string } = { section: 'other', text: [], heading: '' }
  for (const line of lines) {
    const section = sectionOf(line)
    if (section) {
      if (current.text.join('').trim()) output.push(current)
      current = { section, text: [], heading: line.trim() }
      continue
    }
    current.text.push(line)
  }
  if (current.text.join('').trim()) output.push(current)
  return output.map(({ section, text, heading }) => ({ section, text: (heading ? heading + '\n' : '') + text.join('\n').trim() }))
}

const PRIORITY: CanonicalSection[] = ['abstract', 'results', 'methods', 'discussion', 'introduction', 'other']

/**
 * Budget-aware excerpt: Abstract → Results → Methods → Discussion → Introduction.
 * The returned marker tells the analysis prompt that the tail was cut, never a
 * claim that the whole paper is present.
 */
export function structuredExcerpt(text: string, cap = DEFAULT_CAP): { text: string; truncated: boolean; chars: number } {
  const bounded = text.replace(/\n{3,}/g, '\n\n').trim()
  if (bounded.length <= cap) return { text: bounded, truncated: false, chars: bounded.length }
  const sections = splitSections(bounded)
  const buckets = new Map<CanonicalSection, string[]>()
  for (const entry of sections) {
    const bucket = buckets.get(entry.section) ?? []
    bucket.push(entry.text)
    buckets.set(entry.section, bucket)
  }
  const chosen: string[] = []
  let used = 0
  for (const section of PRIORITY) {
    const body = (buckets.get(section) ?? []).join('\n\n').trim()
    if (!body) continue
    const remaining = cap - used
    if (remaining <= 200) break
    const slice = body.length <= remaining ? body : body.slice(0, remaining - 60).replace(/\s+\S*$/, '') + '\n…'
    chosen.push(slice)
    used += slice.length + 2
    if (used >= cap) break
  }
  if (!chosen.length) chosen.push(bounded.slice(0, cap - 60) + '\n…')
  return {
    text: chosen.join('\n\n') + `\n\n[全文已按证据优先级截断：原始 ${bounded.length} 字符，模型可见 ${Math.min(used, cap)} 字符]`,
    truncated: true,
    chars: bounded.length,
  }
}

export interface FullTextDocument {
  text: string
  chars: number
  truncated: boolean
}

/** PDF bytes → cleaned, references-free, priority-truncated full text. */
export async function pdfToFullText(bytes: Uint8Array, options: { cap?: number; signal?: AbortSignal } = {}): Promise<FullTextDocument & { pages: number; method: string }> {
  const extraction = await extractPdfText(bytes, options.signal)
  const cleaned = stripReferenceList(cleanPdfPages(extraction.pages).join('\n\n'))
  if (cleaned.length < 80) throw new Error('PDF 提取到的正文过短；可能是扫描版或仅有图片')
  const excerpt = structuredExcerpt(cleaned.slice(0, MAX_RAW_CHARS), options.cap ?? DEFAULT_CAP)
  return { ...excerpt, pages: extraction.totalPages, method: extraction.method }
}
