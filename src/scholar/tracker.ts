import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { EmailRichBody } from '../types.js'
import { parseScholarAlert } from './email.js'
import {
  defaultFollowedAuthorsPath, loadFollowedAuthors, type FollowedAuthorBook,
} from './filter.js'
import {
  appendFollowedAuthor, defaultIgnoredAuthorsPath, discoverScholarAuthor, loadIgnoredAuthors,
} from './discovery.js'
import {
  normalizePaperTitle, paperDedupeKey, SCHOLAR_SENDER,
  type ScholarAlertPaperType, type ScholarAnalysis, type ScholarPublicationType, type ScholarSource,
} from './types.js'

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_PROCESSED_IDS = 50_000
const MAX_MESSAGE_IDS_PER_PAPER = 200
const EVIDENCE_SCOPES = new Set(['metadata', 'abstract', 'fulltext'])
const ANALYSIS_STATUSES = new Set(['pending', 'running', 'retry', 'done', 'failed'])
const IMPORTABLE_MESSAGE_STATUSES = new Set(['done', 'ignored', 'failed'])

export type TrackerNow = Date | string | number | undefined

/** Renderer contract record; field names are part of the HTML payload schema. */
export interface TrackerPaperRecord {
  id: string
  dedupe_key: string
  title: string
  url: string
  doi?: string
  authors: string[]
  correspondingAuthors: string[]
  publicationType: ScholarPublicationType
  journal?: string
  published_at?: string
  evidence_scope: 'metadata' | 'abstract' | 'fulltext'
  analysis_status: 'pending' | 'running' | 'retry' | 'done' | 'failed'
  analysis_session_id?: string
  last_error?: string
  type?: ScholarAlertPaperType
  matched_author?: string
  cited_paper_title?: string
  target_author?: string
  analysis?: ScholarAnalysis
  warnings: string[]
  sources: ScholarSource[]
  first_seen_at: string
  last_seen_at: string
  message_ids: string[]
  is_new?: boolean
}

export interface TrackerMailInput {
  uid: number | string
  subject?: string
  date?: string
  from?: string
  text: string
  rich?: EmailRichBody
  /** Optional stable Gmail/message id; defaults to `${account || 'default'}:${uid}`. */
  message_id?: string
  account?: string
}

export interface TrackerFilteredMail {
  uid: number | string
  subject: string
  reason: string
}

export interface TrackerSyncResult {
  processed: number
  skipped: number
  filtered: TrackerFilteredMail[]
  newPapers: TrackerPaperRecord[]
  newCitations: number
  newAuthors: string[]
  discardedPapers: number
}

export interface TrackerSyncState {
  version: 1
  last_sync_at: string | null
  processed_message_ids: string[]
  new_paper_ids_last_sync: string[]
  new_authors_last_sync: string[]
  stats: {
    mode?: string
    processed_messages?: number
    skipped_messages?: number
    filtered_messages?: number
    discarded_papers?: number
    new_citations?: number
    papers_total?: number
    messages_total?: number
  }
}

export interface ScholarTrackerOptions {
  followedPath?: string
  ignoredPath?: string
}

export interface TrackerAutoRefresh {
  enabled?: boolean
  interval_seconds?: number
}

function toMillis(now: TrackerNow): number {
  if (now === undefined) return Date.now()
  if (now instanceof Date) return now.getTime()
  if (typeof now === 'number') return now
  const parsed = Date.parse(now)
  if (!Number.isFinite(parsed)) throw new Error('Invalid now value: ' + now)
  return parsed
}

function toIso(now: TrackerNow): string {
  return new Date(toMillis(now)).toISOString()
}

function readJsonFile(path: string, fallback: unknown): unknown {
  if (!existsSync(path)) return fallback
  let source: string
  try {
    source = readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error('Unable to read ' + path + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  try {
    return JSON.parse(source)
  } catch (error) {
    throw new Error('Corrupted JSON state file ' + path + ': ' + (error instanceof Error ? error.message : String(error)))
  }
}

function atomicWriteJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + process.pid + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

function emptyState(): TrackerSyncState {
  return {
    version: 1,
    last_sync_at: null,
    processed_message_ids: [],
    new_paper_ids_last_sync: [],
    new_authors_last_sync: [],
    stats: {},
  }
}

function parseState(value: unknown, path: string): TrackerSyncState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid sync state in ' + path)
  const raw = value as Record<string, unknown>
  if (raw.version !== 1) throw new Error('Unsupported sync_state.json version in ' + path)
  const strings = (input: unknown): string[] => {
    if (input === undefined) return []
    if (!Array.isArray(input) || input.some(item => typeof item !== 'string')) throw new Error('Invalid id list in ' + path)
    return input as string[]
  }
  return {
    version: 1,
    last_sync_at: typeof raw.last_sync_at === 'string' ? raw.last_sync_at : null,
    processed_message_ids: strings(raw.processed_message_ids),
    new_paper_ids_last_sync: strings(raw.new_paper_ids_last_sync),
    new_authors_last_sync: strings(raw.new_authors_last_sync),
    stats: raw.stats && typeof raw.stats === 'object' && !Array.isArray(raw.stats) ? raw.stats as TrackerSyncState['stats'] : {},
  }
}

function parsePapersDb(value: unknown, path: string): TrackerPaperRecord[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid papers database in ' + path)
  const raw = value as { version?: unknown; papers?: unknown }
  if (raw.version !== 1 || !Array.isArray(raw.papers)) throw new Error('Invalid papers_db.json (expected version 1 with a papers array) in ' + path)
  for (const paper of raw.papers) {
    if (!paper || typeof paper !== 'object' || Array.isArray(paper)) throw new Error('Invalid paper record in ' + path)
    const row = paper as Partial<TrackerPaperRecord>
    if (typeof row.id !== 'string' || typeof row.title !== 'string' || typeof row.dedupe_key !== 'string'
      || typeof row.first_seen_at !== 'string' || typeof row.last_seen_at !== 'string' || !Array.isArray(row.message_ids)) {
      throw new Error('Incomplete paper record in ' + path)
    }
  }
  return raw.papers as TrackerPaperRecord[]
}

function textColumn(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function jsonColumn<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) return fallback
  try {
    return JSON.parse(value) as T
  } catch {
    return fallback
  }
}

/**
 * Portable incremental report library. JSON files only (papers_db.json +
 * sync_state.json) inside rootDir; the followed/ignored author files stay at
 * their configured paths and are only ever appended to. The plugin's own
 * SQLite store is accessed read-only through importFromPluginStore.
 */
/** Earliest/latest publication (falling back to first-seen) dates in the library. */
function libraryRange(records: readonly TrackerPaperRecord[]): [string, string] {
  const dates: string[] = []
  for (const record of records) {
    const value = String(record.published_at ?? record.first_seen_at ?? '').trim()
    const match = /^\d{4}(?:-\d{2}(?:-\d{2})?)?/.exec(value)
    if (match) dates.push(match[0])
  }
  if (!dates.length) return ['', '']
  dates.sort()
  return [dates[0], dates[dates.length - 1]]
}

export class ScholarTracker {
  readonly rootDir: string
  readonly followedPath: string
  readonly ignoredPath: string
  readonly papersDbPath: string
  readonly syncStatePath: string
  private papers?: TrackerPaperRecord[]
  private byKey?: Map<string, TrackerPaperRecord>
  private state?: TrackerSyncState
  private processed?: Set<string>

  constructor(rootDir: string, options: ScholarTrackerOptions = {}) {
    if (!rootDir || typeof rootDir !== 'string') throw new TypeError('rootDir must be a non-empty string')
    this.rootDir = rootDir
    this.followedPath = options.followedPath ?? defaultFollowedAuthorsPath()
    this.ignoredPath = options.ignoredPath ?? defaultIgnoredAuthorsPath()
    this.papersDbPath = join(rootDir, 'papers_db.json')
    this.syncStatePath = join(rootDir, 'sync_state.json')
  }

  private ensureLoaded(): void {
    if (!this.papers) {
      this.papers = parsePapersDb(readJsonFile(this.papersDbPath, { version: 1, papers: [] }), this.papersDbPath)
      this.byKey = new Map()
      for (const paper of this.papers) {
        this.byKey.set(paper.dedupe_key, paper)
        this.byKey.set('title:' + normalizePaperTitle(paper.title), paper)
      }
    }
    if (!this.state) {
      this.state = parseState(readJsonFile(this.syncStatePath, emptyState()), this.syncStatePath)
      this.processed = new Set(this.state.processed_message_ids)
    }
  }

  private followedBook(): FollowedAuthorBook {
    // Re-read on every cycle so external edits and newly appended discovery
    // entries are honored without restarting the tracker.
    return loadFollowedAuthors(this.followedPath)
  }

  private findByCandidate(candidate: { title: string; url: string; doi?: string }): { key: string; record?: TrackerPaperRecord } {
    const key = paperDedupeKey(candidate)
    const byKey = this.byKey!
    let record = byKey.get(key)
    if (!record) record = byKey.get('title:' + normalizePaperTitle(candidate.title))
    return { key, record }
  }

  private register(record: TrackerPaperRecord, key: string): void {
    this.byKey!.set(key, record)
    this.byKey!.set('title:' + normalizePaperTitle(record.title), record)
    if (record.doi) this.byKey!.set('doi:' + record.doi, record)
  }

  private newRecordId(key: string): string {
    return 'p_' + createHash('sha1').update(key).digest('hex').slice(0, 16)
  }

  private rememberMessageId(record: TrackerPaperRecord, messageId: string): void {
    if (record.message_ids.includes(messageId)) return
    record.message_ids.push(messageId)
    if (record.message_ids.length > MAX_MESSAGE_IDS_PER_PAPER) {
      record.message_ids = record.message_ids.slice(-MAX_MESSAGE_IDS_PER_PAPER)
    }
  }

  private persist(papersDirty: boolean, mode: string, result: TrackerSyncResult, nowIso: string, newPapers: TrackerPaperRecord[]): void {
    mkdirSync(this.rootDir, { recursive: true, mode: 0o700 })
    const state = this.state!
    state.last_sync_at = nowIso
    state.processed_message_ids = [...this.processed!].slice(-MAX_PROCESSED_IDS)
    state.new_paper_ids_last_sync = newPapers.map(paper => paper.id)
    state.new_authors_last_sync = result.newAuthors
    state.stats = {
      mode,
      processed_messages: result.processed,
      skipped_messages: result.skipped,
      filtered_messages: result.filtered.length,
      discarded_papers: result.discardedPapers,
      new_citations: result.newCitations,
      papers_total: this.papers!.length,
      messages_total: state.processed_message_ids.length,
    }
    if (papersDirty) atomicWriteJson(this.papersDbPath, { version: 1, papers: this.papers! })
    atomicWriteJson(this.syncStatePath, state)
  }

  /** Ingest Scholar alert emails incrementally, discovering new followed authors first. */
  ingestEmails(messages: TrackerMailInput[], options: { now?: TrackerNow; limit?: number } = {}): TrackerSyncResult {
    if (!Array.isArray(messages)) throw new TypeError('messages must be an array')
    const limit = options.limit ?? 12
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new RangeError('limit must be an integer between 1 and 50')
    const nowIso = toIso(options.now)
    this.ensureLoaded()
    let book = this.followedBook()
    const ignored = loadIgnoredAuthors(this.ignoredPath)
    const result: TrackerSyncResult = {
      processed: 0, skipped: 0, filtered: [], newPapers: [], newCitations: 0, newAuthors: [], discardedPapers: 0,
    }
    let papersDirty = false

    for (const [index, mail] of messages.entries()) {
      const uid = mail?.uid ?? ('index-' + index)
      const subject = String(mail?.subject ?? '')
      const messageId = typeof mail?.message_id === 'string' && mail.message_id
        ? mail.message_id
        : `${typeof mail?.account === 'string' && mail.account ? mail.account : 'default'}:${String(uid)}`
      const filter = (reason: string): void => {
        result.filtered.push({ uid, subject, reason: reason.slice(0, 300) })
        this.processed!.add(messageId)
      }
      if (this.processed!.has(messageId)) {
        result.skipped++
        continue
      }
      const from = String(mail?.from ?? '').toLocaleLowerCase()
      if (!from.includes(SCHOLAR_SENDER)) {
        filter('non-scholar-sender')
        continue
      }
      if (!mail || typeof mail.text !== 'string') {
        filter('invalid-message: text body is missing')
        continue
      }
      try {
        // 1. Discovery runs BEFORE parsing so a new author is followed and its
        // papers are accepted in this same run. Ignored authors never append.
        const discovery = discoverScholarAuthor({ subject, text: mail.text, rich: mail.rich, from: mail.from }, book, ignored)
        if (discovery && !result.newAuthors.includes(discovery.name)) {
          book = appendFollowedAuthor(this.followedPath, {
            name: discovery.name, added_at: nowIso, source: 'auto_discovered',
          }, { ignored })
          result.newAuthors.push(discovery.name)
        }
        // 2. Strict parsing against the (possibly updated) followed book.
        const parsed = parseScholarAlert({ subject, text: mail.text, rich: mail.rich }, book, limit)
        if (!parsed.subject.accepted) {
          filter('subject-filtered: ' + parsed.subject.reason)
          continue
        }
        for (const candidate of parsed.papers) {
          let key: string
          let record: TrackerPaperRecord | undefined
          try {
            const found = this.findByCandidate(candidate)
            key = found.key
            record = found.record
          } catch {
            result.discardedPapers++
            continue
          }
          if (record) {
            // Merging updates recency and evidence, never duplicates the node.
            record.last_seen_at = nowIso
            this.rememberMessageId(record, messageId)
            const type = record.type === 'authored' ? 'authored' : candidate.type ?? record.type
            record.type = type
            record.matched_author = type === 'authored'
              ? candidate.matched_author ?? record.matched_author
              : undefined
            if (candidate.authors?.length) record.authors = candidate.authors
            record.cited_paper_title = candidate.cited_paper_title ?? record.cited_paper_title
            record.target_author = candidate.target_author ?? record.target_author
            if (!record.doi && key.startsWith('doi:')) {
              record.doi = key.slice(4)
              record.dedupe_key = key
            }
            this.register(record, key)
          } else {
            const doi = key.startsWith('doi:') ? key.slice(4) : undefined
            record = {
              id: this.newRecordId(key),
              dedupe_key: key,
              title: candidate.title,
              url: candidate.url,
              ...(doi ? { doi } : {}),
              authors: candidate.authors ?? [],
              correspondingAuthors: candidate.correspondingAuthors ?? [],
              publicationType: candidate.publicationType ?? 'unknown',
              evidence_scope: 'metadata',
              analysis_status: 'pending',
              ...(candidate.type ? { type: candidate.type } : {}),
              ...(candidate.matched_author ? { matched_author: candidate.matched_author } : {}),
              ...(candidate.cited_paper_title ? { cited_paper_title: candidate.cited_paper_title } : {}),
              ...(candidate.target_author ? { target_author: candidate.target_author } : {}),
              warnings: [],
              sources: [],
              first_seen_at: nowIso,
              last_seen_at: nowIso,
              message_ids: [messageId],
            }
            this.papers!.push(record)
            this.register(record, key)
            result.newPapers.push(record)
            if (record.type === 'citing') result.newCitations++
          }
          papersDirty = true
        }
        result.discardedPapers += parsed.discarded.length
        this.processed!.add(messageId)
        result.processed++
      } catch (error) {
        filter('parse-error: ' + (error instanceof Error ? error.message : String(error)))
      }
    }

    this.persist(papersDirty, 'json-emails', result, nowIso, result.newPapers)
    return result
  }

  /**
   * Import the existing plugin SQLite store READ-ONLY. Messages are merged by
   * their envelope event_id, so re-importing the same database is an incremental
   * no-op. Pending/processing messages are left for a later import. Analysis and
   * metadata JSON columns are preserved as parsed values. No writes to SQLite.
   */
  importFromPluginStore(sqlitePath: string, options: { now?: TrackerNow } = {}): TrackerSyncResult {
    if (!sqlitePath || typeof sqlitePath !== 'string') throw new TypeError('sqlitePath must be a non-empty string')
    const nowIso = toIso(options.now)
    this.ensureLoaded()
    const result: TrackerSyncResult = {
      processed: 0, skipped: 0, filtered: [], newPapers: [], newCitations: 0, newAuthors: [], discardedPapers: 0,
    }
    let papersDirty = false
    const db = new DatabaseSync(sqlitePath, { readOnly: true })
    try {
      const messages = db.prepare('SELECT id, event_id, status FROM messages ORDER BY created_at, id').all() as unknown as Array<Record<string, unknown>>
      const links = db.prepare('SELECT message_id, paper_id FROM message_papers ORDER BY message_id, position').all() as unknown as Array<Record<string, unknown>>
      const paperRows = db.prepare('SELECT * FROM papers').all() as unknown as Array<Record<string, unknown>>
      const paperById = new Map(paperRows.map(row => [String(row.id), row]))
      const linksByMessage = new Map<string, string[]>()
      const linkedPapers = new Set<string>()
      for (const link of links) {
        const messageId = String(link.message_id)
        const paperId = String(link.paper_id)
        const list = linksByMessage.get(messageId) ?? []
        list.push(paperId)
        linksByMessage.set(messageId, list)
        linkedPapers.add(paperId)
      }

      const mergeRow = (row: Record<string, unknown>, messageId: string | undefined): void => {
        const candidate = {
          title: String(row.title),
          url: String(row.url),
          doi: textColumn(row.doi),
        }
        let key: string
        let record: TrackerPaperRecord | undefined
        try {
          const found = this.findByCandidate(candidate)
          key = found.key
          record = found.record
        } catch {
          result.discardedPapers++
          return
        }
        const rowType: ScholarAlertPaperType | undefined = row.type === 'authored' || row.type === 'citing' ? row.type : undefined
        if (record) {
          if (messageId && record.message_ids.includes(messageId)) return
          // Orphan papers merge by identity only; an unchanged re-import must
          // not bump recency or rewrite the database file.
          if (!messageId) return
          record.last_seen_at = nowIso
          this.rememberMessageId(record, messageId)
          if (!record.doi && candidate.doi) record.doi = candidate.doi
          const authors = jsonColumn<string[]>(row.authors_json, [])
          if (authors.length && !record.authors.length) record.authors = authors
          const corresponding = jsonColumn<string[]>(row.corresponding_authors_json, [])
          if (corresponding.length && !record.correspondingAuthors.length) record.correspondingAuthors = corresponding
          const publicationType = textColumn(row.publication_type)
          if (record.publicationType === 'unknown' && (publicationType === 'review' || publicationType === 'research')) {
            record.publicationType = publicationType
          }
          record.journal = record.journal ?? textColumn(row.journal)
          record.published_at = record.published_at ?? textColumn(row.published_at)
          const scope = textColumn(row.evidence_scope)
          if (scope && EVIDENCE_SCOPES.has(scope) && record.evidence_scope === 'metadata' && scope !== 'metadata') {
            record.evidence_scope = scope as TrackerPaperRecord['evidence_scope']
          }
          const analysis = row.analysis_json ? jsonColumn<ScholarAnalysis | undefined>(row.analysis_json, undefined) : undefined
          if (analysis && !record.analysis) {
            record.analysis = analysis
            record.analysis_session_id = textColumn(row.analysis_session_id) ?? record.analysis_session_id
          }
          const status = textColumn(row.analysis_status)
          if (status && ANALYSIS_STATUSES.has(status) && record.analysis_status !== 'done') {
            record.analysis_status = status as TrackerPaperRecord['analysis_status']
          }
          record.last_error = record.last_error ?? textColumn(row.last_error)
          const warnings = jsonColumn<string[]>(row.metadata_errors_json, [])
          if (warnings.length && !record.warnings.length) record.warnings = warnings
          const sources = jsonColumn<ScholarSource[]>(row.sources_json, [])
          if (sources.length && !record.sources.length) record.sources = sources
          record.type = record.type === 'authored' ? 'authored' : rowType ?? record.type
          record.matched_author = record.matched_author ?? textColumn(row.matched_author)
          record.cited_paper_title = record.cited_paper_title ?? textColumn(row.cited_paper_title)
          record.target_author = record.target_author ?? textColumn(row.target_author)
          this.register(record, key)
          papersDirty = true
          return
        }
        const doi = candidate.doi ?? (key.startsWith('doi:') ? key.slice(4) : undefined)
        const scope = textColumn(row.evidence_scope)
        const status = textColumn(row.analysis_status)
        const publicationType = textColumn(row.publication_type)
        record = {
          id: this.newRecordId(key),
          dedupe_key: key,
          title: candidate.title,
          url: candidate.url,
          ...(doi ? { doi } : {}),
          authors: jsonColumn<string[]>(row.authors_json, []),
          correspondingAuthors: jsonColumn<string[]>(row.corresponding_authors_json, []),
          publicationType: publicationType === 'review' || publicationType === 'research' ? publicationType : 'unknown',
          ...(textColumn(row.journal) ? { journal: textColumn(row.journal) } : {}),
          ...(textColumn(row.published_at) ? { published_at: textColumn(row.published_at) } : {}),
          evidence_scope: scope && EVIDENCE_SCOPES.has(scope) ? scope as TrackerPaperRecord['evidence_scope'] : 'metadata',
          analysis_status: status && ANALYSIS_STATUSES.has(status) ? status as TrackerPaperRecord['analysis_status'] : 'pending',
          ...(textColumn(row.analysis_session_id) ? { analysis_session_id: textColumn(row.analysis_session_id) } : {}),
          ...(textColumn(row.last_error) ? { last_error: textColumn(row.last_error) } : {}),
          ...(rowType ? { type: rowType } : {}),
          ...(textColumn(row.matched_author) ? { matched_author: textColumn(row.matched_author) } : {}),
          ...(textColumn(row.cited_paper_title) ? { cited_paper_title: textColumn(row.cited_paper_title) } : {}),
          ...(textColumn(row.target_author) ? { target_author: textColumn(row.target_author) } : {}),
          ...(row.analysis_json ? { analysis: jsonColumn<ScholarAnalysis | undefined>(row.analysis_json, undefined) } : {}),
          warnings: jsonColumn<string[]>(row.metadata_errors_json, []),
          sources: jsonColumn<ScholarSource[]>(row.sources_json, []),
          first_seen_at: textColumn(row.created_at) ?? nowIso,
          last_seen_at: textColumn(row.updated_at) ?? nowIso,
          message_ids: messageId ? [messageId] : [],
        }
        this.papers!.push(record)
        this.register(record, key)
        result.newPapers.push(record)
        if (record.type === 'citing') result.newCitations++
        papersDirty = true
      }

      for (const message of messages) {
        const eventId = String(message.event_id)
        const status = String(message.status)
        // A still-queued message may gain papers later; leave it unprocessed so
        // the next import picks up the completed work.
        if (!IMPORTABLE_MESSAGE_STATUSES.has(status)) continue
        if (this.processed!.has(eventId)) {
          result.skipped++
          continue
        }
        this.processed!.add(eventId)
        result.processed++
        for (const paperId of linksByMessage.get(String(message.id)) ?? []) {
          const row = paperById.get(paperId)
          if (row) mergeRow(row, eventId)
        }
      }
      // Papers without any message link (e.g. explicit manual imports) merge by
      // identity only; existing records are never touched by a re-import.
      for (const row of paperRows) {
        if (!linkedPapers.has(String(row.id))) mergeRow(row, undefined)
      }
    } finally {
      db.close()
    }
    this.persist(papersDirty, 'plugin-sqlite', result, nowIso, result.newPapers)
    return result
  }

  /** A paper is new on the report for 24h after first sight, or if it arrived in the last sync. */
  isNewOnReport(record: Pick<TrackerPaperRecord, 'id' | 'first_seen_at'>, now: TrackerNow = undefined): boolean {
    this.ensureLoaded()
    if (this.state!.new_paper_ids_last_sync.includes(record.id)) return true
    const firstSeen = Date.parse(record.first_seen_at)
    if (!Number.isFinite(firstSeen)) return false
    return toMillis(now) - firstSeen <= DAY_MS
  }

  reportPayload(options: { now?: TrackerNow; autoRefresh?: TrackerAutoRefresh } = {}): {
    records: TrackerPaperRecord[]
    meta: Record<string, unknown>
  } {
    const now = options.now
    const nowIso = toIso(now)
    this.ensureLoaded()
    const records = this.papers!.map(paper => ({ ...paper, is_new: this.isNewOnReport(paper, now) }))
    let followed: string[] = []
    try {
      followed = this.followedBook().authors.map(author => author.name)
    } catch {
      followed = []
    }
    const state = this.state!
    return {
      records,
      meta: {
        followed_authors: followed,
        ignored_authors: (() => {
          try {
            return loadIgnoredAuthors(this.ignoredPath).authors.map(author => author.name)
          } catch {
            return []
          }
        })(),
        generated_at: nowIso,
        complete: true,
        // Honest reporting range: the actual span of library records, never a
        // fabricated collection window.
        since: libraryRange(records)[0],
        until: libraryRange(records)[1],
        last_sync_at: state.last_sync_at,
        sync: {
          mode: state.stats.mode ?? 'json-emails',
          new_papers: state.new_paper_ids_last_sync.length,
          new_authors: state.new_authors_last_sync,
          processed_messages: state.stats.processed_messages ?? 0,
          skipped_messages: state.stats.skipped_messages ?? 0,
          filtered_messages: state.stats.filtered_messages ?? 0,
          discarded_papers: state.stats.discarded_papers ?? 0,
          total_papers: this.papers!.length,
          last_sync_at: state.last_sync_at,
        },
        auto_refresh: {
          enabled: options.autoRefresh?.enabled === true,
          interval_seconds: options.autoRefresh?.interval_seconds ?? 900,
        },
      },
    }
  }

  /** Debug view used by the CLI --print-state flag. */
  debugState(): Record<string, unknown> {
    this.ensureLoaded()
    return {
      root_dir: this.rootDir,
      followed_path: this.followedPath,
      ignored_path: this.ignoredPath,
      papers_db: this.papersDbPath,
      sync_state: this.syncStatePath,
      papers: this.papers!.length,
      last_sync_at: this.state!.last_sync_at,
      processed_message_ids: this.processed!.size,
      new_paper_ids_last_sync: this.state!.new_paper_ids_last_sync,
      new_authors_last_sync: this.state!.new_authors_last_sync,
      stats: this.state!.stats,
    }
  }
}
