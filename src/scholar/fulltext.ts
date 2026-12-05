import { compile } from 'html-to-text'
import { DomUtils, parseDocument } from 'htmlparser2'
import { downloadPublicBytes } from '../public-download.js'
import { arxivIdOf, biorxivServerOf } from './metadata.js'
import { cleanScholarTitle, decodeScholarTarget, doiOf } from './clean.js'
import { pdfToFullText, structuredExcerpt } from './pdf-text.js'
import { normalizeDoi, normalizePaperTitle } from './types.js'
import type { ScholarFullTextAttempt, ScholarFullTextSource } from './types.js'

const asText = compile({ wordwrap: false, limits: { maxInputLength: 2_000_000, maxDepth: 200, maxChildNodes: 200_000 } })
const clean = (value: unknown): string | undefined => {
  const text = asText(String(value ?? '')).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return text || undefined
}
const object = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
const elements = (root: any, tag: string, output: any[] = []): any[] => {
  const stack = [root]
  let visited = 0
  while (stack.length && visited++ < 80_000) {
    const node = stack.shift()
    if (!node || typeof node !== 'object') continue
    if (node.type === 'tag' && String(node.name).toLocaleLowerCase() === tag) output.push(node)
    if (Array.isArray(node.children)) stack.push(...node.children)
  }
  return output
}
const textNode = (node: any): string => clean(DomUtils.textContent(node)) ?? ''
const childText = (node: any, tag: string): string | undefined =>
  clean((node.children ?? []).filter((child: any) => child.type === 'tag' && String(child.name).toLocaleLowerCase() === tag).map(textNode).join(' '))

const SECTION_MAP: Array<[string, RegExp]> = [
  ['Abstract', /^(?:abstract|summary|摘要)\b/i],
  ['Results', /^(?:results?|findings|结果)\b/i],
  ['Methods', /^(?:materials? and methods?|methods?|methodology|experimental(?: procedures?| section)?|star\s*methods|方法)\b/i],
  ['Discussion', /^(?:discussion|conclusions?|limitations|讨论|结论)\b/i],
  ['Introduction', /^(?:introduction|background|引言|背景)\b/i],
]
function canonicalTitle(title: string): string {
  const text = String(title ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return 'Other'
  for (const [name, pattern] of SECTION_MAP) if (pattern.test(text)) return name
  return text.length <= 90 ? text : 'Other'
}

const JATS_PRIORITY = ['Abstract', 'Results', 'Methods', 'Discussion', 'Introduction']

/** JATS (Europe PMC / bioRxiv / PubMed Central) → labelled, section-priority text. */
export function jatsToSections(xml: string, cap = 60_000): string | undefined {
  if (typeof xml !== 'string' || !xml.trim()) return undefined
  if (xml.length > 2_000_000) throw new Error('Full-text XML exceeds the 2 MiB safety limit')
  const root = parseDocument(xml, { xmlMode: true, recognizeSelfClosing: true })
  const article = elements(root, 'article')[0] ?? root
  const abstractNodes = elements(article, 'abstract')
  const abstract = abstractNodes.map(node => {
    const title = childText(node, 'title')
    const body = clean(node.children?.map((child: any) => textNode(child)).join(' '))
    if (!body) return undefined
    return (title && !/^abstract$/i.test(title) ? title + ': ' : '') + body
  }).filter(Boolean).join('\n\n')
  const sections: Array<{ title: string; body: string }> = []
  const bodyNode = elements(article, 'body')[0]
  if (bodyNode) {
    const visit = (node: any, depth: number): void => {
      if (depth > 12 || !node || typeof node !== 'object') return
      for (const child of node.children ?? []) {
        if (!child || child.type !== 'tag') continue
        if (String(child.name).toLocaleLowerCase() !== 'sec') continue
        const title = childText(child, 'title') ?? ''
        const paragraphs = (child.children ?? [])
          .filter((part: any) => part.type === 'tag' && /^(?:p|list|table-wrap|disp-quote)$/i.test(String(part.name)))
          .map((part: any) => textNode(part)).filter(Boolean)
        if (paragraphs.length) sections.push({ title: canonicalTitle(title), body: paragraphs.join('\n\n') })
        visit(child, depth + 1)
      }
    }
    visit(bodyNode, 0)
  }
  if (!abstract && !sections.length) {
    // Some JATS records only contain paragraph text without <sec> wrappers.
    const fallback = clean(textNode(article))
    return fallback ? structuredExcerpt(fallback, cap).text : undefined
  }
  const ordered: Array<{ title: string; body: string }> = []
  if (abstract) ordered.push({ title: 'Abstract', body: abstract })
  for (const name of JATS_PRIORITY) for (const section of sections) if (section.title === name) ordered.push(section)
  for (const section of sections) if (!JATS_PRIORITY.includes(section.title)) ordered.push(section)
  const text = ordered.map(section => `## ${section.title}\n${section.body}`).join('\n\n')
  if (!text.trim()) return undefined
  return structuredExcerpt(text, cap).text
}

function looksLikeFullTextHtml(url: string): boolean {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname.toLocaleLowerCase()
    return /\.full(?:\.html?)?$/.test(path) || /\/full(?:text)?(?:\/|$)/.test(path) ||
      /\/article\/[^/]+\/full(?:\/|$)/.test(path) || /\/(?:fulltext|full-text)(?:\/|$)/.test(path)
  } catch { return false }
}

function looksLikePdf(url: string): boolean {
  try {
    const parsed = new URL(url)
    return /\.pdf(?:$|[?#])/i.test(parsed.pathname + parsed.search) || /\/pdf\/|\/pdf$/i.test(parsed.pathname)
  } catch { return false }
}

function citationPdfFromHtml(html: string, base: string): { pdf?: string; title?: string } {
  const meta = (name: string): string | undefined => {
    const patterns = [
      new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']+)["']`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:name|property)=["']${name}["']`, 'i'),
    ]
    for (const pattern of patterns) {
      const value = pattern.exec(html)?.[1]
      if (value) return value.replace(/&amp;/g, '&')
    }
    return undefined
  }
  const raw = meta('citation_pdf_url') ?? meta('og:pdf') ?? meta('pdf_url')
  let pdf: string | undefined
  if (raw) { try { pdf = new URL(raw, base).href } catch { pdf = undefined } }
  if (!pdf) {
    const anchor = /<a[^>]+href=["']([^"']+\.pdf(?:\?[^"']*)?)["']/i.exec(html)?.[1]
    if (anchor) { try { pdf = new URL(anchor.replace(/&amp;/g, '&'), base).href } catch { pdf = undefined } }
  }
  return { pdf: pdf && /^https:/i.test(pdf) ? pdf : undefined, title: meta('citation_title')?.trim() }
}

function boundedHtml(text: string): string {
  // Keep the response small but large enough for metadata/abstract extraction.
  return text.slice(0, 2_000_000)
}

interface JsonOptions { retries?: number; timeoutMs?: number }

function transient(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /HTTP (?:408|425|429|5\d\d)\b/.test(message) ||
    /timeout|timed out|aborted|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|network/i.test(message)
}
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'))
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    timer.unref?.()
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('Aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface FullTextRequest {
  title: string
  url?: string
  doi?: string
  pmid?: string
  pmcid?: string
  emailSnippet?: string
}

export interface FullTextResolution {
  text?: string
  source?: ScholarFullTextSource
  attempts: ScholarFullTextAttempt[]
}

export interface ScholarFullTextOptions {
  fetch?: typeof fetch
  download?: (url: string, cap: number, signal?: AbortSignal, options?: { maxRedirects?: number; timeoutMs?: number }) => Promise<Buffer>
  contact?: string
  unpaywallEmail?: string
  now?: () => string
  cap?: number
  timeoutMs?: number
}

/**
 * Legal, free full-text waterfall. Every layer stops the chain on success and
 * every failure is recorded so the card can explain exactly what was tried.
 */
export class ScholarFullTextClient {
  private readonly requestFetch: typeof fetch
  private readonly download: (url: string, cap: number, signal?: AbortSignal, options?: { maxRedirects?: number; timeoutMs?: number }) => Promise<Buffer>
  private readonly contact: string
  private readonly unpaywallEmail: string
  private readonly now: () => string
  private readonly cap: number
  private readonly timeoutMs: number
  private readonly attempts: ScholarFullTextAttempt[] = []

  constructor(options: ScholarFullTextOptions = {}) {
    this.requestFetch = options.fetch ?? globalThis.fetch
    if (typeof this.requestFetch !== 'function') throw new Error('A fetch implementation is required for full-text lookup')
    this.download = options.download ?? downloadPublicBytes
    this.contact = options.contact?.trim() ?? ''
    this.unpaywallEmail = options.unpaywallEmail?.trim() ?? ''
    this.now = options.now ?? (() => new Date().toISOString())
    this.cap = options.cap ?? 48_000
    this.timeoutMs = options.timeoutMs ?? 15000
  }

  private record(source: string, ok: boolean, note: string, url?: string): void {
    this.attempts.push({ source, ok, note, at: this.now(), ...(url ? { url } : {}) })
  }

  private async json(url: string, signal?: AbortSignal, options: JsonOptions = {}): Promise<any> {
    const retries = options.retries ?? 1
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      const active = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs)])
      try {
        const response = await this.requestFetch(url, {
          signal: active,
          headers: { accept: 'application/json', 'user-agent': `dsh-email-scholar/1.0.1-scholar.4${this.contact ? ` (${this.contact})` : ''}` },
          redirect: 'follow',
        })
        if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`)
        const body = await response.text()
        if (body.length > 2_000_000) throw new Error(`Response from ${new URL(url).hostname} exceeds 2 MiB`)
        try { return JSON.parse(body) } catch { throw new Error(`Invalid JSON from ${new URL(url).hostname}`) }
      } catch (error) {
        lastError = error
        if (signal?.aborted || attempt >= retries || !transient(error)) throw error
        await delay(600 * 2 ** attempt, signal)
      }
    }
    throw lastError
  }

  private async string(url: string, signal: AbortSignal | undefined, cap: number, retries = 0): Promise<string> {
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const bytes = await this.download(url, cap, signal, { maxRedirects: 4, timeoutMs: 30_000 })
        return bytes.toString('utf8')
      } catch (error) {
        lastError = error
        if (signal?.aborted || attempt >= retries || !transient(error)) throw error
        await delay(700 * 2 ** attempt, signal)
      }
    }
    throw lastError
  }

  private success(text: string, provider: string, label: string, url: string, extra: { license?: string; truncated?: boolean; chars?: number } = {}): FullTextResolution {
    this.record(label, true, extra.license ? '开放许可：' + extra.license : '正文获取成功', url)
    return {
      text,
      source: { provider, label, url, ...extra },
      attempts: this.attempts.slice(),
    }
  }

  /** 1. Europe PMC FullText XML, only for records that are explicitly open. */
  private async europePmc(request: FullTextRequest, doi: string | undefined, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    const label = 'Europe PMC 全文 XML'
    try {
      const query = request.pmcid ? `PMCID:${request.pmcid}`
        : request.pmid ? `EXT_ID:${request.pmid}`
          : doi ? `DOI:"${doi}"` : `TITLE:"${cleanScholarTitle(request.title).replace(/["\\]/g, ' ')}"`
      const endpoint = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search?' + new URLSearchParams({
        query, resultType: 'core', format: 'json', pageSize: '3',
      })
      const body = await this.json(endpoint, signal, { retries: 2 })
      const rows: any[] = Array.isArray(body?.resultList?.result) ? body.resultList.result : []
      const wantedPmcid = request.pmcid?.toLocaleLowerCase()
      const wantedTitle = normalizePaperTitle(cleanScholarTitle(request.title))
      const row = rows.find(item => {
        if (wantedPmcid) return String(item.pmcid ?? '').toLocaleLowerCase() === wantedPmcid
        if (doi) return normalizeDoi(item.doi) === doi
        return normalizePaperTitle(cleanScholarTitle(item.title)) === wantedTitle
      })
      if (!row) return this.recordFailure(label, 'Europe PMC 没有匹配记录')
      const pmcid = String(row.pmcid ?? '').trim()
      if (!/^PMC\d+$/.test(pmcid)) return this.recordFailure(label, '该记录没有 PMCID，无法读取 Europe PMC 全文')
      if (row.isOpenAccess !== 'Y' || row.inEPMC !== 'Y') {
        return this.recordFailure(label, `PMCID ${pmcid} 存在，但不是 Europe PMC 开放全文（isOpenAccess=${row.isOpenAccess ?? 'N'}）`,
          `https://europepmc.org/article/PMC/${pmcid}`)
      }
      const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/${pmcid}/fullTextXML`
      const xml = await this.string(url, signal, 4 * 1024 * 1024, 2)
      const text = jatsToSections(xml, this.cap)
      if (!text) return this.recordFailure(label, 'Europe PMC 全文 XML 没有可解析的章节', url)
      return this.success(text, 'europe-pmc-fulltext', `${label} (${pmcid})`, url, {
        license: typeof row.license === 'string' ? row.license : undefined,
        truncated: text.includes('全文已按证据优先级截断'),
        chars: text.length,
      })
    } catch (error) {
      return this.recordFailure(label, 'Europe PMC 全文读取失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  private recordFailure(source: string, note: string, url?: string): undefined {
    this.record(source, false, note, url)
    return undefined
  }

  private async acquirePdf(url: string, provider: string, label: string, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    try {
      const bytes = await this.download(url, 25 * 1024 * 1024, signal, { maxRedirects: 4, timeoutMs: 60_000 })
      const head = bytes.subarray(0, 5).toString('latin1')
      if (head !== '%PDF-') return this.recordFailure(label, '链接返回的不是 PDF（可能是登录页或付费墙）', url)
      const document = await pdfToFullText(new Uint8Array(bytes), { cap: this.cap, signal })
      return this.success(document.text, provider, label, url, { truncated: document.truncated, chars: document.chars })
    } catch (error) {
      return this.recordFailure(label, 'PDF 获取/解析失败：' + (error instanceof Error ? error.message : String(error)), url)
    }
  }

  private async tryUrl(url: string, provider: string, label: string, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    if (looksLikePdf(url)) return this.acquirePdf(url, provider, label, signal)
    // Landing page: try its declared citation PDF, then treat it as HTML full text.
    try {
      const html = boundedHtml(await this.string(url, signal, 4 * 1024 * 1024))
      const { pdf } = citationPdfFromHtml(html, url)
      if (pdf) {
        const acquired = await this.acquirePdf(pdf, provider, label, signal)
        if (acquired) return acquired
      }
      // Generic publisher landing pages frequently show only an abstract behind a
      // paywall. Treat HTML as full text only on explicit full-text URLs.
      if (!looksLikeFullTextHtml(url)) return this.recordFailure(label, '页面没有引用 PDF；非全文页面不冒充全文', url)
      const text = clean(html)
      if (text && text.length > 4000 && /abstract/i.test(text) && /methods?/i.test(text) && /results?/i.test(text)) {
        return this.success(structuredExcerpt(text, this.cap).text, provider, label, url, { chars: text.length })
      }
      return this.recordFailure(label, '全文页面没有可提取的正文 HTML', url)
    } catch (error) {
      return this.recordFailure(label, '页面读取失败：' + (error instanceof Error ? error.message : String(error)), url)
    }
  }

  /** 2. OpenAlex best/locations; widest legal OA coverage. */
  private async openAlex(request: FullTextRequest, doi: string | undefined, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    const label = 'OpenAlex OA 链接'
    try {
      const endpoint = doi
        ? `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`
        : 'https://api.openalex.org/works?' + new URLSearchParams({
          'search.title': cleanScholarTitle(request.title), per_page: '1',
          select: 'id,doi,title,best_oa_location,locations,open_access',
        })
      const body = await this.json(endpoint, signal, { retries: 1 })
      const work = doi ? object(body) : object(Array.isArray(body?.results) ? body.results[0] : undefined)
      if (!doi && normalizePaperTitle(cleanScholarTitle(work.title)) !== normalizePaperTitle(cleanScholarTitle(request.title))) {
        return this.recordFailure(label, 'OpenAlex 没有通过题名核验的记录，未用相似标题替代')
      }
      const candidates: Array<{ url: string; location: string }> = []
      for (const location of [work.best_oa_location, ...(Array.isArray(work.locations) ? work.locations : [])]) {
        const item = object(location)
        for (const [key, rank] of [['pdf_url', 0], ['landing_page_url', 1]] as const) {
          const value = typeof item[key] === 'string' ? item[key] : ''
          if (!value || !/^https:\/\//i.test(value)) continue
          if (candidates.some(candidate => candidate.url === value)) continue
          candidates.push({ url: value, location: item.is_oa === false ? 'closed' : String(item.source?.display_name ?? key) })
          if (candidates.length >= 4) break
        }
      }
      if (!candidates.length) return this.recordFailure(label, 'OpenAlex 没有返回可用的 OA 链接')
      for (const candidate of candidates.slice(0, 2)) {
        const acquired = await this.tryUrl(candidate.url, 'openalex-oa', looksLikePdf(candidate.url) ? 'OpenAlex OA PDF' : 'OpenAlex OA 全文页', signal)
        if (acquired) return acquired
      }
      return undefined
    } catch (error) {
      return this.recordFailure(label, 'OpenAlex 查询失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  /** 2b. Unpaywall needs the user's own email; skipped rather than spoofed. */
  private async unpaywall(request: FullTextRequest, doi: string | undefined, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    const label = 'Unpaywall OA'
    if (!doi) return this.recordFailure(label, '没有 DOI，Unpaywall 无法查询')
    if (!this.unpaywallEmail) return this.recordFailure(label, '未在设置页填写 Unpaywall 邮箱，已跳过合规请求')
    try {
      const endpoint = `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(this.unpaywallEmail)}`
      const body = object(await this.json(endpoint, signal, { retries: 1 }))
      const locations: any[] = [body.best_oa_location, ...(Array.isArray(body.oa_locations) ? body.oa_locations : [])]
      const urls: string[] = []
      for (const location of locations) {
        const item = object(location)
        for (const key of ['url_for_pdf', 'url']) {
          const value = typeof item[key] === 'string' ? item[key] : ''
          if (value && /^https:\/\//i.test(value) && !urls.includes(value)) urls.push(value)
        }
        if (urls.length >= 3) break
      }
      if (!urls.length) return this.recordFailure(label, 'Unpaywall 没有返回开放获取链接')
      for (const url of urls.slice(0, 2)) {
        const acquired = await this.tryUrl(url, 'unpaywall-oa', looksLikePdf(url) ? 'Unpaywall OA PDF' : 'Unpaywall OA 全文页', signal)
        if (acquired) return acquired
      }
      return undefined
    } catch (error) {
      return this.recordFailure(label, 'Unpaywall 查询失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  /** 3. arXiv / bioRxiv / medRxiv / ChemRxiv direct routes. */
  private async preprint(request: FullTextRequest, doi: string | undefined, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    const text = `${request.url ?? ''} ${doi ?? ''}`
    const arxiv = arxivIdOf(text)
    if (arxiv) {
      const result = await this.acquirePdf(`https://arxiv.org/pdf/${arxiv}`, 'arxiv', 'arXiv PDF', signal)
      if (result) return result
    }
    if (doi && /^10\.1101\//.test(doi)) {
      const preferred = biorxivServerOf(request.url) ?? 'biorxiv'
      const servers: Array<'biorxiv' | 'medrxiv'> = preferred === 'medrxiv' ? ['medrxiv', 'biorxiv'] : ['biorxiv', 'medrxiv']
      for (const server of servers) {
        const label = `${server === 'medrxiv' ? 'medRxiv' : 'bioRxiv'} 全文`
        try {
          const body = object(await this.json(`https://api.biorxiv.org/details/${server}/${encodeURIComponent(doi)}`, signal, { retries: 1 }))
          const rows: any[] = Array.isArray(body.collection) ? body.collection : []
          if (!rows.length) { this.record(label, false, `${server} 没有该预印本记录`); continue }
          const latest = rows.slice().sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0))[0]
          const jats = typeof latest.jatsxml === 'string' ? latest.jatsxml : ''
          if (/^https:\/\//i.test(jats)) {
            try {
              const xml = await this.string(jats, signal, 4 * 1024 * 1024)
              const parsed = jatsToSections(xml, this.cap)
              if (parsed) return this.success(parsed, server + '-fulltext', `${label} XML`, jats, { license: typeof latest.license === 'string' ? latest.license : undefined })
              this.record(label, false, 'JATS XML 没有可解析章节', jats)
            } catch (error) {
              this.record(label, false, 'JATS XML 读取失败：' + (error instanceof Error ? error.message : String(error)), jats)
            }
          }
          const version = Number(latest.version)
          const pdf = `https://www.${server}.org/content/${doi}${Number.isSafeInteger(version) && version > 0 ? 'v' + version : ''}.full.pdf`
          const acquired = await this.acquirePdf(pdf, server, `${label} PDF`, signal)
          if (acquired) return acquired
        } catch (error) {
          this.record(label, false, `${server} 查询失败：` + (error instanceof Error ? error.message : String(error)))
        }
      }
    }
    if (/10\.26434\/chemrxiv|chemrxiv\.org/i.test(text) && doi) {
      // ChemRxiv's API is Cloudflare-protected; a landing-page PDF meta tag is
      // the only legal, non-bypassing route left.
      const url = request.url && /^https:\/\/(?:www\.)?chemrxiv\.org\//i.test(request.url) ? request.url : `https://chemrxiv.org/engage/chemrxiv/article-details/${encodeURIComponent(doi)}`
      return this.tryUrl(url, 'chemrxiv', 'ChemRxiv 预印本', signal)
    }
    return undefined
  }

  /** 3b. Semantic Scholar's openAccessPdf as the final API fallback. */
  private async semanticScholar(request: FullTextRequest, doi: string | undefined, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    const label = 'Semantic Scholar OA PDF'
    try {
      const fields = 'title,openAccessPdf,externalIds'
      const endpoint = doi
        ? `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=${fields}`
        : `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(cleanScholarTitle(request.title))}&limit=3&fields=${fields}`
      const body = await this.json(endpoint, signal, { retries: 2 })
      const rows: any[] = doi ? [object(body)] : (Array.isArray(body?.data) ? body.data : [])
      const wantedTitle = normalizePaperTitle(cleanScholarTitle(request.title))
      const row = rows.find(item => {
        if (doi) return true
        return normalizePaperTitle(cleanScholarTitle(item.title)) === wantedTitle
      })
      if (!row) return this.recordFailure(label, 'Semantic Scholar 没有通过题名核验的记录')
      const arxiv = arxivIdOf(object(row.externalIds).ArXiv)
      if (arxiv) {
        const result = await this.acquirePdf(`https://arxiv.org/pdf/${arxiv}`, 'semantic-scholar-arxiv', 'Semantic Scholar → arXiv PDF', signal)
        if (result) return result
      }
      const pdf = typeof row.openAccessPdf?.url === 'string' ? row.openAccessPdf.url : ''
      if (!pdf || !/^https:\/\//i.test(pdf)) return this.recordFailure(label, 'Semantic Scholar 记录没有 openAccessPdf')
      return await this.acquirePdf(pdf, 'semantic-scholar', label, signal)
    } catch (error) {
      return this.recordFailure(label, 'Semantic Scholar 查询失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  /** 3c. Last resort: the publisher/DOI landing page's citation_pdf_url. */
  private async landing(request: FullTextRequest, signal?: AbortSignal): Promise<FullTextResolution | undefined> {
    const raw = decodeScholarTarget(request.url).url
    if (!raw) return this.recordFailure('出版商 OA 链接', '没有可读取的原文链接')
    if (/scholar\.google\./i.test(raw)) return this.recordFailure('出版商 OA 链接', '只有 Google Scholar 检索页，没有出版商原文链接')
    if (looksLikePdf(raw)) return this.acquirePdf(raw, 'publisher-pdf', '出版商 PDF', signal)
    return this.tryUrl(raw, 'publisher-oa', '出版商 OA 链接', signal)
  }

  async resolve(request: FullTextRequest, signal?: AbortSignal): Promise<FullTextResolution> {
    this.attempts.length = 0
    const doi = normalizeDoi(request.doi) ?? doiOf(request.url)
    const stages: Array<() => Promise<FullTextResolution | undefined>> = [
      () => this.europePmc(request, doi, signal),
      () => this.openAlex(request, doi, signal),
      () => this.unpaywall(request, doi, signal),
      () => this.preprint(request, doi, signal),
      () => this.semanticScholar(request, doi, signal),
      () => this.landing(request, signal),
    ]
    for (const stage of stages) {
      if (signal?.aborted) break
      const result = await stage()
      if (result?.text) return result
    }
    return { attempts: this.attempts.slice() }
  }
}
