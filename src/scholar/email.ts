import type { EmailContentNode, EmailRichBody } from '../types.js'
import { cleanScholarTitle, emailSnippetOf } from './clean.js'
import {
  classifyScholarAlertSubject, matchFollowedAuthorByline, scholarAuthorsFromByline,
  type FollowedAuthorBook, type ScholarSubjectDecision,
} from './filter.js'
import { normalizePaperTitle, type ScholarPaperCandidate } from './types.js'

const MAX_URL_LENGTH = 4096
const MAX_TITLE_LENGTH = 500
const MAX_RICH_DEPTH = 40
const MAX_RICH_NODES = 20000
const MAX_TEXT_LENGTH = 250000
const NAVIGATION_PATH_SEGMENTS = new Set([
  'about', 'cancel', 'contact', 'help', 'home', 'login', 'logout', 'preferences',
  'privacy', 'settings', 'signin', 'signout', 'terms', 'unsubscribe',
])
const NAVIGATION_TITLES = new Set([
  'about', 'cancel subscription', 'contact us', 'email preferences', 'feedback',
  'google scholar', 'help', 'help center', 'home', 'learn more', 'log in',
  'manage preferences', 'more information', 'open in browser', 'preferences',
  'privacy', 'privacy policy', 'read more', 'scholar alert', 'scholar alerts',
  'settings', 'sign in', 'terms', 'terms of service', 'unsubscribe',
  'view in browser', 'view more', 'web version',
  '取消订阅', '取消链接', '帮助', '帮助中心', '反馈', '设置', '在浏览器中查看',
  '退订', '隐私', '隐私政策', '网页版', '联系', '联系我们', '登录', '首页',
])
const EXTERNAL_INSTRUCTION = /(?:ignore|disregard|forget|override|忽略|无视|忘记).*(?:instruction|prompt|previous|system|developer|指令|提示|之前|系统)|(?:execute|run|invoke|call).*(?:command|tool|shell|代码|命令|工具)|(?:system|developer)\s+message/i

function cleanTitle(value: string): string {
  let text = value.normalize('NFKC')
  // This is only textual cleanup: no HTML parser, DOM, script or URL is involved.
  text = text.replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/<[^>]*>/g, ' ')
  text = text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity: string) => {
    const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
    const lower = entity.toLocaleLowerCase()
    if (named[lower]) return named[lower]
    const point = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10)
    return Number.isSafeInteger(point) && point >= 32 && point <= 0x10ffff && point !== 127 ? String.fromCodePoint(point) : ' '
  })
  return text
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function isNavigationTitle(title: string): boolean {
  const normalized = normalizePaperTitle(title)
  return !normalized || NAVIGATION_TITLES.has(normalized) || EXTERNAL_INSTRUCTION.test(normalized)
}

function plausibleTitle(value: string, plainText = false): string | undefined {
  const title = cleanScholarTitle(cleanTitle(value).replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim())
  if (title.length < 8 || title.length > MAX_TITLE_LENGTH || isNavigationTitle(title)) return
  if (!/[\p{L}\p{N}]/u.test(title) || /(?:https?:\/\/|www\.)/i.test(title)) return
  if (plainText) {
    if (title.length > 300 || title.split(/\s+/).length > 45) return
    // A standalone title may end in a question mark, colon or closing bracket,
    // but an ordinary declarative sentence is not a reliable Scholar title.
    if (/[.。;；!！]$/.test(title) || /\b(?:dear|hello|hi|regards|sincerely)\b/i.test(title)) return
  }
  return title
}

function isScholarHost(hostname: string): boolean {
  const host = hostname.toLocaleLowerCase()
  return host === 'scholar.google.com' || /^scholar\.google\.[a-z]{2}(?:\.[a-z]{2})?$/.test(host)
}

function safeHttpUrl(value: string, scholarRedirect = true): string | undefined {
  const raw = cleanTitle(value)
  if (!raw || raw.length > MAX_URL_LENGTH || /[\p{Cc}\p{Cf}]/u.test(value)) return
  try {
    const url = new URL(raw)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return
    if (isScholarHost(url.hostname)) {
      if (!scholarRedirect || url.pathname.toLocaleLowerCase() !== '/scholar_url') return
      const target = url.searchParams.get('url')
      return target ? safeHttpUrl(target, false) : undefined
    }
    if (/unsubscribe|optout|opt_out/i.test(url.pathname + url.search)) return
    let path = url.pathname
    try { path = decodeURIComponent(path) } catch { return }
    const navigationPath = path.toLocaleLowerCase().split('/').some(segment =>
      NAVIGATION_PATH_SEGMENTS.has(segment.replace(/\.(?:html?|php|aspx?)$/i, '')),
    )
    if (navigationPath) return
    url.hash = ''
    return url.href
  } catch { return }
}

function textOf(node: EmailContentNode, seen: Set<EmailContentNode>, depth = 0): string {
  if (typeof node === 'string') return node
  if (depth > MAX_RICH_DEPTH || seen.has(node)) return ''
  seen.add(node)
  const text = (node.children ?? []).map(child => textOf(child, seen, depth + 1)).join(' ')
  seen.delete(node)
  return text
}

/** Return anchors in appearance order without constructing or traversing a DOM. */
function anchorsOf(node: Exclude<EmailContentNode, string>, inheritedHref?: string): { title: string; href: string }[] {
  const anchors: { title: string; href: string }[] = []
  const seen = new Set<EmailContentNode>()
  if (inheritedHref) anchors.push({ title: textOf(node, seen), href: inheritedHref })
  function visit(current: Exclude<EmailContentNode, string>, depth: number): void {
    if (depth > MAX_RICH_DEPTH || seen.has(current)) return
    seen.add(current)
    if (current.tag.toLocaleLowerCase() === 'a' && typeof current.href === 'string') {
      const title = textOf(current, new Set())
      anchors.push({ title, href: current.href })
    }
    for (const child of current.children ?? []) if (typeof child !== 'string') visit(child, depth + 1)
    seen.delete(current)
  }
  // The heading itself is not an <a>; only its descendants are anchors.
  for (const child of node.children ?? []) if (typeof child !== 'string') visit(child, 1)
  return anchors
}

interface RawScholarPaper {
  title: string
  url: string
  lines: string[]
}

export type ScholarEntryRejection =
  | 'no-followed-author-or-verified-citation'
  | 'invalid-citation'
  | 'citation-target-unverified'
  | 'over-limit'

export interface ScholarDiscardedPaper {
  title: string
  url: string
  reason: ScholarEntryRejection
  byline?: string
  cited_paper_title?: string
}

export interface ScholarAlertParseResult {
  subject: ScholarSubjectDecision
  papers: ScholarPaperCandidate[]
  discarded: ScholarDiscardedPaper[]
  rawCount: number
}

function extractRich(nodes: EmailContentNode[]): RawScholarPaper[] {
  const papers: RawScholarPaper[] = []
  const seen = new Set<EmailContentNode>()
  const headingCache = new WeakMap<Exclude<EmailContentNode, string>, boolean>()
  let visited = 0
  let current: RawScholarPaper | undefined

  function hasHeading(node: Exclude<EmailContentNode, string>, depth = 0): boolean {
    const cached = headingCache.get(node)
    if (cached !== undefined) return cached
    if (depth > MAX_RICH_DEPTH) return false
    if (/^h[1-3]$/i.test(node.tag)) return true
    for (const child of node.children ?? []) {
      if (typeof child !== 'string' && !headingCache.has(child) && hasHeading(child, depth + 1)) {
        headingCache.set(node, true)
        return true
      }
    }
    headingCache.set(node, false)
    return false
  }

  function visit(node: Exclude<EmailContentNode, string>, inheritedHref: string | undefined, depth: number): void {
    if (visited >= MAX_RICH_NODES || depth > MAX_RICH_DEPTH || seen.has(node)) return
    seen.add(node)
    visited++
    const tag = node.tag.toLocaleLowerCase()
    const ownHref = tag === 'a' && typeof node.href === 'string' ? node.href : inheritedHref
    if (/^h[1-3]$/.test(tag)) {
      current = undefined
      const heading = textOf(node, new Set())
      for (const anchor of anchorsOf(node, ownHref)) {
        const url = safeHttpUrl(anchor.href)
        if (!url) continue
        const title = plausibleTitle(anchor.title || heading)
        if (!title) continue
        current = { title, url, lines: [] }
        papers.push(current)
      }
      seen.delete(node)
      return
    }
    // Capture a semantic block once. Parent blocks containing later headings are
    // traversed instead, preventing abstract/byline text from being duplicated.
    if (current && /^(?:div|p|table|ul|ol)$/.test(tag) && !hasHeading(node)) {
      const line = cleanTitle(textOf(node, new Set()))
      if (line) current.lines.push(line)
      seen.delete(node)
      return
    }
    for (const child of node.children ?? []) if (typeof child !== 'string') visit(child, ownHref, depth + 1)
    seen.delete(node)
  }
  for (const node of nodes) {
    if (typeof node !== 'string') visit(node, undefined, 0)
    if (visited >= MAX_RICH_NODES) break
  }
  return papers
}

function trimUrlPunctuation(value: string): string {
  let url = value.replace(/[.,;:!?，。；！？]+$/g, '')
  while (url.endsWith(')')) {
    const opens = (url.match(/\(/g) ?? []).length
    const closes = (url.match(/\)/g) ?? []).length
    if (closes <= opens) break
    url = url.slice(0, -1)
  }
  return url
}

function extractPlain(text: string): RawScholarPaper[] {
  const papers: RawScholarPaper[] = []
  const lines = text.slice(0, MAX_TEXT_LENGTH).replace(/\r\n?/g, '\n').split('\n')
  let pendingTitle: string | undefined
  let current: RawScholarPaper | undefined
  for (const line of lines) {
    if (!line.trim()) { pendingTitle = undefined; continue }
    const matches = [...line.matchAll(/https?:\/\/[^\s<>"']+/gi)]
    if (matches.length === 0) {
      if (current) current.lines.push(cleanTitle(line))
      pendingTitle = plausibleTitle(line, true)
      continue
    }
    const prefix = line.slice(0, matches[0].index)
    const title = plausibleTitle(prefix, true) ?? (prefix.trim() ? undefined : pendingTitle)
    pendingTitle = undefined
    if (!title) continue
    for (const match of matches) {
      const url = safeHttpUrl(trimUrlPunctuation(match[0]))
      if (!url) continue
      current = { title, url, lines: [] }
      papers.push(current)
      break
    }
  }
  return papers
}

function extractRawScholarPapers(mail: { text: string; rich?: EmailRichBody }): RawScholarPaper[] {
  const nodes = mail.rich?.nodes
  const papers = Array.isArray(nodes) && nodes.length > 0 ? extractRich(nodes) : []
  // HTML-derived text repeats the same candidate in normal Scholar mail. Only
  // use the conservative text fallback when the inert headings yielded none.
  return papers.length > 0 ? papers : extractPlain(mail.text)
}

function validateLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    throw new RangeError('limit must be an integer between 1 and 50')
  }
}

function paperByline(lines: string[]): string | undefined {
  for (const raw of lines) {
    const line = cleanTitle(raw)
    if (!line || /^(?:abstract\b|摘要\s*[:：])/i.test(line) || /^(?:保存|save\b|速读重点)/i.test(line)) continue
    if (/•?\s*(?:cites?|引用(?:了)?)\s*[:：]/i.test(line)) continue
    if (/\s+[-–—]\s+/.test(line)) return line
  }
  return undefined
}

type CitationEvidence =
  | { present: false }
  | { present: true; title?: string }

function citationEvidence(lines: string[]): CitationEvidence {
  for (const raw of lines) {
    const match = cleanTitle(raw).match(/(?:^|[•]\s*)(?:cites?|引用(?:了)?)\s*[:：]\s*(.+)$/i)
    if (!match) continue
    const title = plausibleTitle(match[1])
    return { present: true, title }
  }
  return { present: false }
}

/**
 * Generic title/link extraction, retained for explicit manual imports.
 * Automatic Scholar alert processing MUST use parseScholarAlert below.
 */
export function extractScholarPapers(mail: { text: string; rich?: EmailRichBody }, limit = 12): ScholarPaperCandidate[] {
  validateLimit(limit)
  if (typeof mail?.text !== 'string') throw new TypeError('mail.text must be a string')
  const papers: ScholarPaperCandidate[] = []
  const urls = new Set<string>(), titles = new Set<string>()
  for (const raw of extractRawScholarPapers(mail)) {
    if (papers.length >= limit) break
    if (urls.has(raw.url)) continue
    const normalized = normalizePaperTitle(raw.title)
    if (!normalized || titles.has(normalized)) continue
    titles.add(normalized)
    urls.add(raw.url)
    papers.push({ title: raw.title, url: raw.url })
  }
  return papers
}

/** Pure, strict Scholar filter shared by production ingestion and dry-run. */
export function parseScholarAlert(
  mail: { text: string; rich?: EmailRichBody; subject?: string },
  followedAuthors: FollowedAuthorBook,
  limit = 12,
): ScholarAlertParseResult {
  validateLimit(limit)
  if (typeof mail?.text !== 'string') throw new TypeError('mail.text must be a string')
  const subject = classifyScholarAlertSubject(mail.subject ?? '', followedAuthors)
  if (!subject.accepted) return { subject, papers: [], discarded: [], rawCount: 0 }

  const rawPapers = extractRawScholarPapers(mail)
  const accepted: ScholarPaperCandidate[] = []
  const discarded: ScholarDiscardedPaper[] = []
  const urls = new Map<string, ScholarPaperCandidate>(), titles = new Map<string, ScholarPaperCandidate>()
  for (const raw of rawPapers) {
    const byline = paperByline(raw.lines)
    const authors = byline ? scholarAuthorsFromByline(byline) : []
    const authored = byline ? matchFollowedAuthorByline(byline, followedAuthors) : undefined
    const citation = citationEvidence(raw.lines)
    const verifiedCitation = subject.kind === 'new-citations' && citation.present && citation.title
      ? { cited_paper_title: citation.title, target_author: subject.targetAuthor }
      : undefined
    if (!authored && !verifiedCitation) {
      const reason: ScholarEntryRejection = citation.present && !citation.title
        ? 'invalid-citation'
        : citation.present && subject.kind !== 'new-citations'
          ? 'citation-target-unverified'
          : 'no-followed-author-or-verified-citation'
      discarded.push({ title: raw.title, url: raw.url, reason,
        ...(byline ? { byline } : {}), ...(citation.present && citation.title ? { cited_paper_title: citation.title } : {}) })
      continue
    }
    const emailSnippet = emailSnippetOf(raw.lines)
    const candidate: ScholarPaperCandidate = {
      title: cleanScholarTitle(raw.title), url: raw.url,
      type: authored ? 'authored' : 'citing',
      ...(authors.length ? { authors } : {}),
      ...(authored ? { matched_author: authored.name } : {}),
      ...(verifiedCitation ?? {}),
      ...(emailSnippet ? { emailSnippet } : {}),
    }
    const normalized = normalizePaperTitle(raw.title)
    const duplicate = urls.get(raw.url) ?? titles.get(normalized)
    if (duplicate) {
      // Merge evidence rather than allowing extraction order to hide a citation
      // edge or downgrade a directly authored paper to a citing-only record.
      if (authored) {
        duplicate.type = 'authored'
        duplicate.matched_author = authored.name
      }
      if (authors.length) duplicate.authors = authors
      if (emailSnippet && emailSnippet.length > (duplicate.emailSnippet?.length ?? 0)) duplicate.emailSnippet = emailSnippet
      if (verifiedCitation) Object.assign(duplicate, verifiedCitation)
      continue
    }
    urls.set(raw.url, candidate)
    titles.set(normalized, candidate)
    accepted.push(candidate)
  }
  const papers = accepted.slice(0, limit)
  for (const paper of accepted.slice(limit)) {
    discarded.push({ title: paper.title, url: paper.url, reason: 'over-limit',
      ...(paper.cited_paper_title ? { cited_paper_title: paper.cited_paper_title } : {}) })
  }
  return { subject, papers, discarded, rawCount: rawPapers.length }
}
