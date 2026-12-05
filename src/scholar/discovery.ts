import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EmailContentNode, EmailRichBody } from '../types.js'
import {
  loadFollowedAuthors, matchFollowedAuthorName, parseFollowedAuthors, parseIgnoredAuthors,
  serializeFollowedAuthors, type FollowedAuthorBook, type ScholarAlertKind,
} from './filter.js'

const MAX_CONFIG_BYTES = 256_000
const MAX_AUTHORS = 100
const MAX_RICH_DEPTH = 40
const MAX_RICH_NODES = 20_000
const MAX_TEXT_LENGTH = 250_000
const MAX_FOOTER_CANDIDATES = 8
const NAME_PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'la', 'di'])
/** Same subject-level hard deny list as the strict alert classifier. */
const DENIED_SUBJECT = /\brecommended\s+articles?\b|\bnew\s+related\s+research\b|推荐文章|新(?:的)?相关研究(?:工作)?/iu
const KEYWORD_TARGET = /research|articles?|citations?|alert|scholar|machine learning|深度学习|研究/i
const SUBJECT_DASH = /^(.+?)\s*[-–—]\s*((?:new\s+(?:articles?|citations?))|新文章|新引用|新增引用)\s*$/iu
const SUBJECT_LOCALIZED_CITATION = /^(.+?)\s*的文章新增了\s*\d+\s*次引用\s*$/u
const UNFOLLOW_EN = /stop\s+following\s+(.+)$/i
const UNFOLLOW_ZH = /取消关注\s*(.+)$/

export interface ScholarAuthorDiscovery {
  name: string
  kind: ScholarAlertKind
  /** Bounded human-readable evidence (subject line or footer anchor text). */
  evidence: string
}

export interface AppendAuthorEntry {
  name: string
  aliases?: string[]
  added_at?: string
  source?: 'manual' | 'auto_discovered'
}

/** lib/scholar/discovery.js -> package-root/ignored_authors.json (next to followed_authors.json). */
export function defaultIgnoredAuthorsPath(): string {
  return fileURLToPath(new URL('../../ignored_authors.json', import.meta.url))
}

/** Tolerant of a missing file only; malformed content fails closed like the followed list. */
export function loadIgnoredAuthors(path = defaultIgnoredAuthorsPath()): FollowedAuthorBook {
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { authors: [] }
    throw error
  }
  if (Buffer.byteLength(source, 'utf8') > MAX_CONFIG_BYTES) throw new Error('ignored_authors.json exceeds 256000 bytes')
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (error) {
    throw new Error('Invalid ignored_authors.json: ' + (error instanceof Error ? error.message : String(error)))
  }
  return parseIgnoredAuthors(value)
}

export function isIgnoredAuthor(name: string, ignoredBook: FollowedAuthorBook): boolean {
  return matchFollowedAuthorName(name, ignoredBook) !== undefined
}

/**
 * Common English Scholar byline abbreviations: dotted initials, bare initials,
 * and a joined-initials variant for multi-given-name authors. Particles attach
 * to the family name. Never returns the exact input; capped at 8 aliases.
 */
export function generateAuthorAliases(name: string): string[] {
  const tokens = name.normalize('NFKC').trim().split(/\s+/).filter(Boolean)
  if (tokens.length < 2 || tokens.length > 8) return []
  let familyStart = tokens.length - 1
  while (familyStart > 1 && NAME_PARTICLES.has(tokens[familyStart - 1].toLocaleLowerCase().replace(/\.$/, ''))) familyStart--
  const family = tokens.slice(familyStart).join(' ')
  const given = tokens.slice(0, familyStart)
  if (!given.length || given.some(token => !/^[A-Za-z]/.test(token))) return []
  const initials = given.map(token => token[0].toUpperCase())
  const variants = new Set<string>()
  variants.add(initials.map(initial => initial + '.').join(' ') + ' ' + family)
  variants.add(initials.join(' ') + ' ' + family)
  if (initials.length >= 2) variants.add(initials.join('') + ' ' + family)
  const input = name.normalize('NFKC').trim().replace(/\s+/g, ' ')
  return [...variants].filter(alias => alias !== input).slice(0, 8)
}

/** Conservative person-name heuristic; keyword/topic targets must never become authors. */
export function isPlausiblePersonName(value: string): boolean {
  const name = value.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!name || name.length > 120 || KEYWORD_TARGET.test(name) || /\d/.test(name)) return false
  const tokens = name.split(' ')
  if (tokens.length < 2 || tokens.length > 4) return false
  return tokens.every(token => {
    if (!/^[\p{L}][\p{L}\p{M}.'’-]*$/u.test(token)) return false
    return /^[A-Z]/.test(token) || /^\p{Script=Han}/u.test(token)
  })
}

function cleanCandidate(value: string): string {
  return value.normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:google\s+scholar|scholar\s+alert)\s*[:：-]\s*/i, '')
    .replace(/^(?:articles?\s+by|papers?\s+by)\s+/i, '')
    .replace(/(?:'s|’s)\s+articles?$/i, '')
    .replace(/所著(?:文章|论文)$/u, '')
    .replace(/[.。…]+$/g, '')
    .trim()
}

function subjectCandidate(subject: string): { name: string; kind: ScholarAlertKind } | undefined {
  const dash = subject.match(SUBJECT_DASH)
  if (dash) {
    return {
      name: cleanCandidate(dash[1]),
      kind: /citations?|引用/i.test(dash[2]) ? 'new-citations' : 'new-articles',
    }
  }
  const localized = subject.match(SUBJECT_LOCALIZED_CITATION)
  if (localized) return { name: cleanCandidate(localized[1]), kind: 'new-citations' }
  return undefined
}

function footerKind(subject: string): ScholarAlertKind {
  return /\bnew\s+citations?\b|新引用|新增引用|次引用/i.test(subject) ? 'new-citations' : 'new-articles'
}

/** Inert text extraction, same bounded style as email.ts: no DOM, no HTML parsing. */
function textOf(node: EmailContentNode, seen: Set<EmailContentNode>, depth = 0): string {
  if (typeof node === 'string') return node
  if (depth > MAX_RICH_DEPTH || seen.has(node)) return ''
  seen.add(node)
  const text = (node.children ?? []).map(child => textOf(child, seen, depth + 1)).join(' ')
  seen.delete(node)
  return text
}

function unfollowFromRich(nodes: EmailContentNode[]): string[] {
  const candidates: string[] = []
  const seen = new Set<EmailContentNode>()
  let visited = 0
  function visit(node: Exclude<EmailContentNode, string>, depth: number): void {
    if (visited >= MAX_RICH_NODES || depth > MAX_RICH_DEPTH || seen.has(node)) return
    seen.add(node)
    visited++
    if (node.tag.toLocaleLowerCase() === 'a') {
      const text = textOf(node, new Set()).replace(/\s+/g, ' ').trim()
      const match = text.match(UNFOLLOW_EN) ?? text.match(UNFOLLOW_ZH)
      if (match) candidates.push(match[1])
      if (candidates.length >= MAX_FOOTER_CANDIDATES) { seen.delete(node); return }
    }
    for (const child of node.children ?? []) {
      if (typeof child !== 'string') visit(child, depth + 1)
      if (candidates.length >= MAX_FOOTER_CANDIDATES) break
    }
    seen.delete(node)
  }
  for (const node of nodes) {
    if (typeof node !== 'string') visit(node, 0)
    if (visited >= MAX_RICH_NODES || candidates.length >= MAX_FOOTER_CANDIDATES) break
  }
  return candidates
}

function unfollowFromText(text: string): string[] {
  const candidates: string[] = []
  const lines = text.slice(0, MAX_TEXT_LENGTH).replace(/\r\n?/g, '\n').split('\n').slice(0, 5000)
  for (const line of lines) {
    const match = line.match(UNFOLLOW_EN) ?? line.match(UNFOLLOW_ZH)
    if (match) candidates.push(match[1])
    if (candidates.length >= MAX_FOOTER_CANDIDATES) break
  }
  return candidates
}

type CandidateVerdict = 'invalid' | 'followed' | 'ignored' | 'ok'
function verdict(name: string, book: FollowedAuthorBook, ignored: FollowedAuthorBook): CandidateVerdict {
  if (!isPlausiblePersonName(name)) return 'invalid'
  if (matchFollowedAuthorName(name, book)) return 'followed'
  if (isIgnoredAuthor(name, ignored)) return 'ignored'
  return 'ok'
}

/**
 * Discover a NEW followed author from strong, author-specific Scholar evidence
 * only: an exact alert subject target or an author-specific unfollow footer.
 * Recommended/related alerts, ignored names, keyword targets and already
 * followed authors always return undefined.
 */
export function discoverScholarAuthor(
  mail: { subject?: string; text: string; rich?: EmailRichBody; from?: string },
  book: FollowedAuthorBook,
  ignored: FollowedAuthorBook = { authors: [] },
): ScholarAuthorDiscovery | undefined {
  if (!mail || typeof mail.text !== 'string') return undefined
  const subject = (mail.subject ?? '').normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()
  if (DENIED_SUBJECT.test(subject)) return undefined

  const fromSubject = subjectCandidate(subject)
  if (fromSubject) {
    const result = verdict(fromSubject.name, book, ignored)
    // A followed or ignored subject target identifies the alert's owner; never
    // fall through to invent a different author from the footer.
    if (result === 'followed' || result === 'ignored') return undefined
    if (result === 'ok') {
      return { name: fromSubject.name, kind: fromSubject.kind, evidence: 'subject: ' + subject.slice(0, 300) }
    }
  }

  const nodes = mail.rich?.nodes
  const footer = (Array.isArray(nodes) && nodes.length ? unfollowFromRich(nodes) : [])
  const rawCandidates = footer.length ? footer : unfollowFromText(mail.text)
  for (const raw of rawCandidates) {
    const name = cleanCandidate(raw)
    const result = verdict(name, book, ignored)
    if (result === 'followed' || result === 'ignored') return undefined
    if (result !== 'ok') continue
    const anchor = String(raw).replace(/\s+/g, ' ').trim().slice(0, 200)
    return { name, kind: footerKind(subject), evidence: 'footer: stop following ' + anchor }
  }
  return undefined
}

function writeBookAtomic(path: string, book: FollowedAuthorBook): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + process.pid + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, JSON.stringify(serializeFollowedAuthors(book), null, 2) + '\n', {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    })
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/**
 * Atomically append one author (tmp file + rename, mode 0600). Re-reads and
 * revalidates the file first; refuses duplicates, ignored names, ambiguous
 * alias collisions and books over the 100-author cap. Returns the updated book.
 */
export function appendFollowedAuthor(
  path: string,
  entry: AppendAuthorEntry,
  options: { ignored?: FollowedAuthorBook } = {},
): FollowedAuthorBook {
  if (!entry || typeof entry.name !== 'string') throw new TypeError('entry.name must be a string')
  const current: FollowedAuthorBook = existsSync(path) ? loadFollowedAuthors(path) : { authors: [] }
  const name = entry.name.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!name) throw new Error('Author name must not be empty')
  if (matchFollowedAuthorName(name, current)) throw new Error('Author is already followed: ' + name)
  if (options.ignored && matchFollowedAuthorName(name, options.ignored)) {
    throw new Error('Author is on the ignore list: ' + name)
  }
  const aliases = entry.aliases ?? generateAuthorAliases(name)
  if (options.ignored) {
    for (const alias of aliases) {
      const owner = matchFollowedAuthorName(alias, options.ignored)
      if (owner) throw new Error(`Alias "${alias}" collides with ignored author ${owner.name}`)
    }
  }
  if (current.authors.length >= MAX_AUTHORS) throw new Error('followed_authors.json is limited to ' + MAX_AUTHORS + ' authors')
  const next = parseFollowedAuthors({
    authors: [
      ...serializeFollowedAuthors(current).authors,
      {
        name, aliases,
        added_at: entry.added_at ?? new Date().toISOString(),
        source: entry.source ?? 'auto_discovered',
      },
    ],
  })
  writeBookAtomic(path, next)
  return next
}

/** Same atomic append pattern for ignored_authors.json (default source: manual). */
export function appendIgnoredAuthor(path: string, entry: AppendAuthorEntry): FollowedAuthorBook {
  if (!entry || typeof entry.name !== 'string') throw new TypeError('entry.name must be a string')
  const current: FollowedAuthorBook = existsSync(path) ? loadIgnoredAuthors(path) : { authors: [] }
  const name = entry.name.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!name) throw new Error('Author name must not be empty')
  if (matchFollowedAuthorName(name, current)) throw new Error('Author is already ignored: ' + name)
  if (current.authors.length >= MAX_AUTHORS) throw new Error('ignored_authors.json is limited to ' + MAX_AUTHORS + ' authors')
  const next = parseIgnoredAuthors({
    authors: [
      ...serializeFollowedAuthors(current).authors,
      {
        name,
        aliases: entry.aliases ?? generateAuthorAliases(name),
        added_at: entry.added_at ?? new Date().toISOString(),
        source: entry.source ?? 'manual',
      },
    ],
  })
  writeBookAtomic(path, next)
  return next
}
