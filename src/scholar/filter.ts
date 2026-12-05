import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const MAX_CONFIG_BYTES = 256_000
const MAX_AUTHORS = 100
const MAX_ALIASES = 32
const MAX_NAME_LENGTH = 200

export interface FollowedAuthor {
  /** Canonical name used in citation-graph output. */
  name: string
  /** Scholar byline variants, including initials with or without periods. */
  aliases: string[]
  /** Optional ISO timestamp recorded when the entry was appended. Legacy files omit it. */
  added_at?: string
  /** Optional provenance: 'manual' or 'auto_discovered'. Legacy files omit it. */
  source?: string
}

export interface ResolvedFollowedAuthor extends FollowedAuthor {
  signatures: string[]
}

export interface FollowedAuthorBook {
  authors: ResolvedFollowedAuthor[]
}

export interface FollowedAuthorMatch {
  name: string
  matchedName: string
  byline: string
}

export type ScholarAlertKind = 'new-articles' | 'new-citations'
export type ScholarSubjectRejection =
  | 'empty-subject'
  | 'recommended-or-related'
  | 'unsupported-subject'
  | 'missing-target-author'
  | 'keyword-or-unfollowed-target'

export type ScholarSubjectDecision = {
  accepted: true
  kind: ScholarAlertKind
  targetAuthor: string
  subjectTarget: string
} | {
  accepted: false
  reason: ScholarSubjectRejection
  kind?: ScholarAlertKind
  subjectTarget?: string
}

/** lib/scholar/filter.js -> package-root/followed_authors.json. */
export function defaultFollowedAuthorsPath(): string {
  return fileURLToPath(new URL('../../followed_authors.json', import.meta.url))
}

export function normalizeAuthorName(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase()
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim().replace(/\s+/g, ' ')
}

/** Also join adjacent initials so "A. Y. Ting" matches Scholar's "AY Ting". */
function authorNameSignatures(value: string): string[] {
  const normalized = normalizeAuthorName(value)
  if (!normalized) return []
  const words = normalized.split(' ')
  const signatures = new Set([words.join(' ')])
  let initialCount = 0
  while (initialCount < words.length - 1 && words[initialCount].length === 1) initialCount++
  if (initialCount > 0) {
    signatures.add([words.slice(0, initialCount).join(''), ...words.slice(initialCount)].join(' '))
  }
  return [...signatures]
}

function boundedName(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(label + ' must be a string')
  const name = value.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!name || name.length > MAX_NAME_LENGTH || /[\0\r\n]/.test(name) || !authorNameSignatures(name).length) {
    throw new Error(label + ' must be a non-empty, bounded author name')
  }
  return name
}

function boundedAddedAt(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value.trim() || value.length > 40 || !Number.isFinite(Date.parse(value))) {
    throw new Error(label + ' must be an ISO timestamp string')
  }
  return value
}

function boundedSource(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined
  if (value !== 'manual' && value !== 'auto_discovered') {
    throw new Error(label + " must be 'manual' or 'auto_discovered'")
  }
  return value
}

/** Validate configuration eagerly: malformed or ambiguous aliases fail closed. */
function parseAuthors(value: unknown, label: string, allowEmpty: boolean): FollowedAuthorBook {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must contain an object')
  const rows = (value as { authors?: unknown }).authors
  const minimum = allowEmpty ? 0 : 1
  if (!Array.isArray(rows) || rows.length < minimum || rows.length > MAX_AUTHORS) {
    throw new Error(label + ' authors must contain between ' + minimum + ' and ' + MAX_AUTHORS + ' entries')
  }
  const owners = new Map<string, string>()
  const names = new Set<string>()
  const authors: ResolvedFollowedAuthor[] = rows.map((row, index) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('authors[' + index + '] must be an object')
    const input = row as { name?: unknown; aliases?: unknown; added_at?: unknown; source?: unknown }
    const name = boundedName(input.name, 'authors[' + index + '].name')
    const canonical = normalizeAuthorName(name)
    if (names.has(canonical)) throw new Error('Duplicate followed author: ' + name)
    names.add(canonical)
    const addedAt = boundedAddedAt(input.added_at, 'authors[' + index + '].added_at')
    const source = boundedSource(input.source, 'authors[' + index + '].source')
    if (input.aliases !== undefined && !Array.isArray(input.aliases)) throw new Error('authors[' + index + '].aliases must be an array')
    const aliases = input.aliases ?? []
    if (aliases.length > MAX_ALIASES) throw new Error('Too many aliases for ' + name)
    const allNames = [name, ...aliases.map((alias, aliasIndex) => boundedName(alias, 'authors[' + index + '].aliases[' + aliasIndex + ']'))]
    const signatures = new Set<string>()
    for (const variant of allNames) {
      for (const signature of authorNameSignatures(variant)) {
        const owner = owners.get(signature)
        if (owner && owner !== name) throw new Error('Ambiguous author alias "' + variant + '" shared by ' + owner + ' and ' + name)
        owners.set(signature, name)
        signatures.add(signature)
      }
    }
    return {
      name, aliases: [...new Set(allNames.slice(1))], signatures: [...signatures],
      ...(addedAt !== undefined ? { added_at: addedAt } : {}),
      ...(source !== undefined ? { source } : {}),
    }
  })
  return { authors }
}

export function parseFollowedAuthors(value: unknown): FollowedAuthorBook {
  return parseAuthors(value, 'followed_authors.json', true)
}

/** Same strict validation, but an empty ignore list is a valid initial state. */
export function parseIgnoredAuthors(value: unknown): FollowedAuthorBook {
  return parseAuthors(value, 'ignored_authors.json', true)
}

/** Canonical config JSON: name/aliases/added_at/source only; signatures are derived on load. */
export function serializeFollowedAuthors(book: FollowedAuthorBook): { authors: FollowedAuthor[] } {
  return {
    authors: book.authors.map(author => ({
      name: author.name,
      aliases: [...author.aliases],
      ...(author.added_at !== undefined ? { added_at: author.added_at } : {}),
      ...(author.source !== undefined ? { source: author.source } : {}),
    })),
  }
}

export function loadFollowedAuthors(path = defaultFollowedAuthorsPath()): FollowedAuthorBook {
  let source: string
  try { source = readFileSync(path, 'utf8') }
  catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { authors: [] }
    throw error
  }
  if (Buffer.byteLength(source, 'utf8') > MAX_CONFIG_BYTES) throw new Error('followed_authors.json exceeds 256000 bytes')
  let value: unknown
  try { value = JSON.parse(source) } catch (error) {
    throw new Error('Invalid followed_authors.json: ' + (error instanceof Error ? error.message : String(error)))
  }
  return parseFollowedAuthors(value)
}

export function matchFollowedAuthorName(value: string, book: FollowedAuthorBook): ResolvedFollowedAuthor | undefined {
  const signatures = new Set(authorNameSignatures(value))
  return book.authors.find(author => author.signatures.some(signature => signatures.has(signature)))
}

/** Split only Scholar's byline, never the abstract or complete email body. */
export function scholarAuthorsFromByline(byline: string): string[] {
  const authorPart = byline.normalize('NFKC').split(/\s+[-–—]\s+/, 1)[0]
  return authorPart.split(/\s*,\s*/).slice(0, 100).map(value => value
    .replace(/(?:…|\.\.\.)+$/g, '')
    .replace(/\s+(?:et\s+al\.?|等)$/i, '')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim().replace(/\s+/g, ' '))
    .filter(value => value && authorNameSignatures(value).length > 0)
}

export function matchFollowedAuthorByline(byline: string, book: FollowedAuthorBook): FollowedAuthorMatch | undefined {
  for (const authorName of scholarAuthorsFromByline(byline)) {
    const author = matchFollowedAuthorName(authorName, book)
    if (author) return { name: author.name, matchedName: authorName, byline }
  }
  return undefined
}

function cleanSubject(value: string): string {
  return value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()
}

function cleanSubjectTarget(value: string): string {
  return value.trim()
    .replace(/^(?:google\s+scholar|scholar\s+alert)\s*[:：-]\s*/i, '')
    .replace(/^(?:articles?\s+by|papers?\s+by)\s+/i, '')
    .replace(/(?:'s|’s)\s+articles?$/i, '')
    .replace(/所著(?:文章|论文)$/u, '')
    .trim()
}

function subjectKindAndTarget(subject: string): { kind: ScholarAlertKind; target: string } | { kind?: ScholarAlertKind; target?: string } {
  const denied = /\brecommended\s+articles?\b|\bnew\s+related\s+research\b|推荐文章|新(?:的)?相关研究(?:工作)?/iu
  if (denied.test(subject)) return {}
  const localizedCitation = subject.match(/^(.*?)\s*的文章新增了\s*\d+\s*次引用/u)
  if (localizedCitation) return { kind: 'new-citations', target: cleanSubjectTarget(localizedCitation[1]) }

  const isCitation = /\bnew\s+citations?\b/i.test(subject) || /新引用|新增引用/u.test(subject)
  const isArticle = /\bnew\s+articles?\b/i.test(subject) || /新文章/iu.test(subject)
  if (!isCitation && !isArticle) return {}
  const kind: ScholarAlertKind = isCitation ? 'new-citations' : 'new-articles'

  const dash = subject.match(/^(.*?)\s+[-–—]\s+(?:new\s+(?:articles?|citations?)|新文章|新引用|新增引用)(?:\s|$)/iu)
  if (dash) return { kind, target: cleanSubjectTarget(dash[1]) }
  const english = subject.match(kind === 'new-citations'
    ? /\bnew\s+citations?\s+(?:to|for)\s+(.+)$/i
    : /\bnew\s+articles?\s+(?:by|from)\s+(.+)$/i)
  if (english) return { kind, target: cleanSubjectTarget(english[1]) }
  return { kind, target: '' }
}

/** Subject-level hard filter. No body parsing happens when this rejects. */
export function classifyScholarAlertSubject(rawSubject: string, book: FollowedAuthorBook): ScholarSubjectDecision {
  const subject = cleanSubject(rawSubject)
  if (!subject) return { accepted: false, reason: 'empty-subject' }
  if (/\brecommended\s+articles?\b|\bnew\s+related\s+research\b|推荐文章|新(?:的)?相关研究(?:工作)?/iu.test(subject)) {
    return { accepted: false, reason: 'recommended-or-related' }
  }
  const parsed = subjectKindAndTarget(subject)
  if (!parsed.kind) return { accepted: false, reason: 'unsupported-subject' }
  const subjectTarget = cleanSubjectTarget(parsed.target ?? '')
  if (!subjectTarget) return { accepted: false, reason: 'missing-target-author', kind: parsed.kind }
  const author = matchFollowedAuthorName(subjectTarget, book)
  if (!author) return { accepted: false, reason: 'keyword-or-unfollowed-target', kind: parsed.kind, subjectTarget }
  return { accepted: true, kind: parsed.kind, targetAuthor: author.name, subjectTarget }
}
