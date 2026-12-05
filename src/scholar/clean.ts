/**
 * Small, dependency-free normalizers shared by the Scholar email parser and every
 * external metadata/full-text query. They only rewrite text and URLs; they never
 * fetch, execute or interpret anything.
 */

const LEADING_BRACKET = /^\s*\[\s*(?:html|pdf|book|citation|html\s+full\s*text|pdf\s+full\s*text|b|c|d|p|t|only\s+html|only\s+pdf)\s*\]\s*/i
const LEADING_LABEL = /^\s*(?:html|pdf|book|citation)\s*[:：]\s*/i

/** Google Scholar alerts prefix titles with "[HTML]", "[PDF]", "[BOOK]" or "[CITATION]". */
export function cleanScholarTitle(value: unknown): string {
  let text = String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  for (let index = 0; index < 4; index += 1) {
    const next = text.replace(LEADING_BRACKET, '').replace(LEADING_LABEL, '').trim()
    if (next === text) break
    text = next
  }
  return text
}

/** Scholar wraps every result link in a redirect; the payload holds the real target. */
export function decodeScholarTarget(value: unknown): { url?: string; doi?: string; redirect: boolean } {
  const raw = String(value ?? '').trim()
  if (!raw || raw.length > 4096) return { redirect: false }
  let url: URL
  try { url = new URL(raw) } catch { return { redirect: false } }
  const host = url.hostname.toLocaleLowerCase()
  const scholar = host === 'scholar.google.com' || /^scholar\.google\.[a-z]{2}(?:\.[a-z]{2})?$/.test(host)
  if (!scholar) return { url: safeHttps(url.href), doi: doiOf(url.href), redirect: false }
  // scholar_url?url=... / scholar_url?q=... ; also the older /url?q= redirect.
  const keys = ['url', 'q', 'u', 'target']
  for (const key of keys) {
    const candidate = url.searchParams.get(key)
    if (!candidate) continue
    let target: URL
    try { target = new URL(candidate) } catch { continue }
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) continue
    const href = safeHttps(target.href)
    if (!href) continue
    return { url: href, doi: doiOf(href) ?? doiOf(candidate), redirect: true }
  }
  return { redirect: true }
}

function safeHttps(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return undefined
    url.hash = ''
    // Publisher links are overwhelmingly HTTPS; upgrading avoids sending the
    // policy-controlled downloader an unsupported plain-HTTP destination.
    if (url.protocol === 'http:') url.protocol = 'https:'
    return url.href
  } catch { return undefined }
}

const DOI_IN_TEXT = /10\.\d{4,9}\/[^\s<>"'?#'，。；、]+/i

export function doiOf(value: unknown): string | undefined {
  const text = String(value ?? '')
  if (!text) return undefined
  const decoded = (() => { try { return decodeURIComponent(text) } catch { return text } })()
  const direct = DOI_IN_TEXT.exec(decoded)?.[0]
  if (!direct) return undefined
  const normalized = direct.replace(/[.,;:)\]]+$/, '').toLocaleLowerCase()
  return /^10\.\d{4,9}\/[^\s<>]{1,500}$/i.test(normalized) ? normalized : undefined
}

const BYLINE = /\s+[-–—]\s+/
const CITATION = /(?:•?\s*)?(?:cites?|引用(?:了)?)\s*[:：]/i
const MAIL_ACTION = /^(?:保存|速读重点|列出快讯|取消快讯|取消订阅|Save|Quick read|List alert|Unsubscribe|View all|Read more|Report this email|Google\s+(?:Scholar|学术搜索).*)$/i

/**
 * Keep the evidence that Scholar actually put in the alert body. This is not an
 * abstract and is labelled as an email snippet everywhere downstream.
 */
export function emailSnippetOf(lines: string[] | undefined, cap = 2000): string | undefined {
  if (!Array.isArray(lines) || !lines.length) return undefined
  const kept: string[] = []
  let size = 0
  for (const raw of lines) {
    const line = String(raw ?? '').replace(/\s+/g, ' ').trim()
    if (!line || MAIL_ACTION.test(line) || CITATION.test(line) || BYLINE.test(line)) continue
    if (/^(?:abstract|摘要)\s*[:：]?$/i.test(line)) continue
    if (line.length < 24) continue
    kept.push(line)
    size += line.length
    if (size >= cap) break
  }
  const text = kept.join(' ').trim()
  return text.length >= 24 ? text.slice(0, cap) : undefined
}

/** Normalize a DOI-bearing URL or bare DOI into the canonical DOI form. */
export function scholarDoi(...values: unknown[]): string | undefined {
  for (const value of values) {
    const doi = doiOf(value)
    if (doi) return doi
  }
  return undefined
}
