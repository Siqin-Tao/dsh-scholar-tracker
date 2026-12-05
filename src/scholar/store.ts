import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  normalizePaperTitle, normalizeScholarPreferences, paperDedupeKey,
  type ScholarAnalysis, type ScholarEnvelope, type ScholarFullTextAttempt, type ScholarFullTextSource,
  type ScholarJob, type ScholarMessage, type ScholarMetadata, type ScholarPaper, type ScholarPaperCandidate, type ScholarPreferences,
} from './types.js'

const PREFS_KEY = 'current'
const json = (value: unknown): string => JSON.stringify(value)
const object = <T>(value: unknown, fallback: T): T => {
  try { return JSON.parse(String(value)) as T } catch { return fallback }
}
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined
const iso = (): string => new Date().toISOString()

export interface ScholarPaperQuery {
  search?: string
  favorite?: boolean
  unread?: boolean
  status?: string
  sort?: 'author' | 'updated' | 'dismissed'
  /** false/default returns visible library papers; true returns only the recycle bin. */
  dismissed?: boolean
  /** Only verified authored/citing records; all other records are hidden. */
  eligibleOnly?: boolean
  limit?: number
  offset?: number
}

export interface ScholarStoreSnapshot {
  papers: number
  unread: number
  favorites: number
  jobs: Record<string, number>
  lastError?: string
}

/** One profile-owned SQLite store. All multi-row transitions run in transactions. */
export class ScholarStore {
  readonly file: string
  private readonly db: DatabaseSync
  private closed = false

  constructor(readonly root: string, initialPreferences: ScholarPreferences) {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    try { chmodSync(root, 0o700) } catch { /* Filesystems without POSIX modes still get DatabaseSync permissions. */ }
    this.file = join(root, 'scholar-v1.sqlite3')
    this.db = new DatabaseSync(this.file)
    try { chmodSync(this.file, 0o600) } catch { /* Best effort on non-POSIX filesystems. */ }
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS preferences (
        id TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, event_id TEXT NOT NULL UNIQUE,
        account TEXT NOT NULL, folder TEXT NOT NULL,
        uid TEXT NOT NULL, uid_validity INTEGER NOT NULL,
        sender TEXT NOT NULL, subject TEXT NOT NULL, date TEXT,
        status TEXT NOT NULL, last_error TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS papers (
        id TEXT PRIMARY KEY, dedupe_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL, discovered_from TEXT NOT NULL DEFAULT 'scholar-alerts', url TEXT NOT NULL, doi TEXT,
        authors_json TEXT NOT NULL, corresponding_authors_json TEXT NOT NULL DEFAULT '[]', publication_type TEXT NOT NULL DEFAULT 'unknown',
        type TEXT, matched_author TEXT, cited_paper_title TEXT, target_author TEXT,
        journal TEXT, published_at TEXT,
        abstract TEXT, full_text TEXT, evidence_scope TEXT NOT NULL,
        full_text_source_json TEXT, full_text_attempts_json TEXT NOT NULL DEFAULT '[]',
        email_snippet TEXT, local_pdf_path TEXT, reanalysis_requested INTEGER NOT NULL DEFAULT 0,
        sources_json TEXT NOT NULL, metadata_errors_json TEXT NOT NULL,
        analysis_json TEXT, analysis_status TEXT NOT NULL,
        analysis_session_id TEXT, last_error TEXT,
        read_at TEXT, favorite INTEGER NOT NULL DEFAULT 0,
        dismissed INTEGER NOT NULL DEFAULT 0, dismissed_at TEXT,
        note TEXT, note_updated_at TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS papers_updated ON papers(updated_at DESC);
      CREATE TABLE IF NOT EXISTS paper_tombstones (
        dedupe_key TEXT PRIMARY KEY, title TEXT NOT NULL, deleted_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS message_papers (
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
        position INTEGER NOT NULL, PRIMARY KEY(message_id, paper_id)
      );
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        paper_id TEXT REFERENCES papers(id) ON DELETE CASCADE,
        kind TEXT NOT NULL, status TEXT NOT NULL,
        attempt INTEGER NOT NULL, max_attempts INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL, lease_until INTEGER NOT NULL,
        last_error TEXT, session_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS message_job_once ON jobs(message_id) WHERE kind = 'message';
      CREATE UNIQUE INDEX IF NOT EXISTS analysis_job_once ON jobs(paper_id) WHERE kind = 'analysis';
      CREATE INDEX IF NOT EXISTS jobs_claim ON jobs(status, next_attempt_at, lease_until);
    `)
    if (!(this.db.prepare('PRAGMA table_info(papers)').all() as unknown as Array<{name: string}>).some(column => column.name === 'discovered_from')) {
      this.db.prepare("ALTER TABLE papers ADD COLUMN discovered_from TEXT NOT NULL DEFAULT 'scholar-alerts'").run()
    }
    const paperColumns = this.db.prepare('PRAGMA table_info(papers)').all() as unknown as Array<{name: string}>
    const existingColumns = new Set(paperColumns.map(column => column.name))
    for (const column of ['type', 'matched_author', 'cited_paper_title', 'target_author']) {
      if (!existingColumns.has(column)) this.db.prepare('ALTER TABLE papers ADD COLUMN ' + column + ' TEXT').run()
    }
    if (!existingColumns.has('corresponding_authors_json')) this.db.prepare("ALTER TABLE papers ADD COLUMN corresponding_authors_json TEXT NOT NULL DEFAULT '[]'").run()
    if (!existingColumns.has('publication_type')) this.db.prepare("ALTER TABLE papers ADD COLUMN publication_type TEXT NOT NULL DEFAULT 'unknown'").run()
    if (!existingColumns.has('dismissed')) this.db.prepare('ALTER TABLE papers ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0').run()
    if (!existingColumns.has('dismissed_at')) this.db.prepare('ALTER TABLE papers ADD COLUMN dismissed_at TEXT').run()
    if (!existingColumns.has('note')) this.db.prepare('ALTER TABLE papers ADD COLUMN note TEXT').run()
    if (!existingColumns.has('note_updated_at')) this.db.prepare('ALTER TABLE papers ADD COLUMN note_updated_at TEXT').run()
    if (!existingColumns.has('full_text_source_json')) this.db.prepare('ALTER TABLE papers ADD COLUMN full_text_source_json TEXT').run()
    if (!existingColumns.has('full_text_attempts_json')) this.db.prepare("ALTER TABLE papers ADD COLUMN full_text_attempts_json TEXT NOT NULL DEFAULT '[]'").run()
    if (!existingColumns.has('email_snippet')) this.db.prepare('ALTER TABLE papers ADD COLUMN email_snippet TEXT').run()
    if (!existingColumns.has('local_pdf_path')) this.db.prepare('ALTER TABLE papers ADD COLUMN local_pdf_path TEXT').run()
    if (!existingColumns.has('reanalysis_requested')) this.db.prepare('ALTER TABLE papers ADD COLUMN reanalysis_requested INTEGER NOT NULL DEFAULT 0').run()
    this.db.exec('CREATE INDEX IF NOT EXISTS papers_dismissed ON papers(dismissed, dismissed_at DESC)')
    const now = iso()
    this.db.prepare('INSERT OR IGNORE INTO preferences(id, value_json, updated_at) VALUES (?, ?, ?)')
      .run(PREFS_KEY, json(initialPreferences), now)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getPreferences(): ScholarPreferences {
    const row = this.db.prepare('SELECT value_json FROM preferences WHERE id = ?').get(PREFS_KEY)
    return normalizeScholarPreferences(object<Partial<ScholarPreferences>>(row?.value_json, {}))
  }

  savePreferences(patch: Partial<ScholarPreferences>): ScholarPreferences {
    return this.transaction(() => {
      const next = normalizeScholarPreferences(patch, this.getPreferences())
      this.db.prepare('UPDATE preferences SET value_json = ?, updated_at = ? WHERE id = ?')
        .run(json(next), iso(), PREFS_KEY)
      return next
    })
  }

  /** Pure local work only: safe to call inside the upstream 10-second envelope callback. */
  ingestEnvelope(event: ScholarEnvelope, preferences: ScholarPreferences): { id: string; inserted: boolean } {
    return this.transaction(() => {
      const id = createHash('sha256').update(event.eventId).digest('hex')
      const now = iso()
      const result = this.db.prepare(`INSERT OR IGNORE INTO messages(
        id, event_id, account, folder, uid, uid_validity, sender, subject, date,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
        .run(id, event.eventId, event.account, event.folder, String(event.uid), event.uidValidity,
          event.sender, event.subject ?? '', event.date ?? null, now, now)
      if (Number(result.changes) === 0) return { id, inserted: false }
      this.db.prepare(`INSERT INTO jobs(id, message_id, kind, status, attempt, max_attempts,
        next_attempt_at, lease_until, created_at, updated_at)
        VALUES (?, ?, 'message', 'pending', 0, ?, 0, 0, ?, ?)`)
        .run(randomUUID(), id, preferences.maxAttempts, now, now)
      return { id, inserted: true }
    })
  }

  claimJob(now = Date.now(), leaseMs = 300_000): ScholarJob | undefined {
    return this.transaction(() => {
      this.db.prepare(`UPDATE jobs SET status = CASE WHEN attempt >= max_attempts THEN 'failed' ELSE 'retry' END,
        last_error = 'Recovered expired worker lease', lease_until = 0, updated_at = ?
        WHERE status = 'running' AND lease_until > 0 AND lease_until <= ?`).run(iso(), now)
      const row = this.db.prepare(`SELECT * FROM jobs WHERE
        (status IN ('pending', 'retry') AND next_attempt_at <= ?)
        ORDER BY created_at LIMIT 1`).get(now) as Record<string, unknown> | undefined
      if (!row) {
        this.syncFailedPaperStatuses()
        return undefined
      }
      this.db.prepare(`UPDATE jobs SET status = 'running', attempt = attempt + 1,
        lease_until = ?, last_error = NULL, updated_at = ? WHERE id = ?`)
        .run(now + leaseMs, iso(), String(row.id))
      if (row.kind === 'analysis') this.db.prepare(`UPDATE papers SET analysis_status = 'running', updated_at = ? WHERE id = ?`).run(iso(), String(row.paper_id))
      if (row.kind === 'message') this.db.prepare(`UPDATE messages SET status = 'processing', updated_at = ? WHERE id = ?`).run(iso(), String(row.message_id))
      return this.getJob(String(row.id))
    })
  }

  private syncFailedPaperStatuses(): void {
    this.db.prepare(`UPDATE papers SET analysis_status = 'failed', last_error = COALESCE(last_error, 'Analysis attempts exhausted')
      WHERE analysis_status IN ('pending','running','retry') AND id IN (
        SELECT paper_id FROM jobs WHERE kind = 'analysis' AND status = 'failed'
      )`).run()
  }

  getJob(id: string): ScholarJob {
    const row = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!row) throw new Error('Unknown Scholar job')
    return {
      id: String(row.id), messageId: text(row.message_id), paperId: text(row.paper_id),
      kind: row.kind as ScholarJob['kind'], status: row.status as ScholarJob['status'],
      attempt: Number(row.attempt), maxAttempts: Number(row.max_attempts),
      nextAttemptAt: Number(row.next_attempt_at), leaseUntil: Number(row.lease_until),
      lastError: text(row.last_error), sessionId: text(row.session_id),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    }
  }

  completeMessage(messageId: string, count: number, ignoreReason?: string): void {
    this.transaction(() => {
      this.db.prepare(`UPDATE jobs SET status = 'done', lease_until = 0, last_error = NULL, updated_at = ? WHERE message_id = ? AND kind = 'message'`).run(iso(), messageId)
      this.db.prepare(`UPDATE messages SET status = 'done', last_error = NULL, updated_at = ? WHERE id = ?`).run(iso(), messageId)
      if (count === 0) this.db.prepare(`UPDATE messages SET status = 'ignored', last_error = ?, updated_at = ? WHERE id = ?`)
        .run(ignoreReason ?? 'No eligible followed-author papers found', iso(), messageId)
    })
  }

  upsertCandidates(messageId: string | undefined, candidates: ScholarPaperCandidate[], maxAttempts: number): ScholarPaper[] {
    return this.transaction(() => {
      const output: ScholarPaper[] = []
      for (const [position, candidate] of candidates.entries()) {
        const key = paperDedupeKey(candidate)
        const titleKey = 'title:' + normalizePaperTitle(candidate.title)
        if (this.hasTombstone(key) || this.hasTombstone(titleKey)) continue
        const doi = key.startsWith('doi:') ? key.slice(4) : undefined
        let row: { id: string; dedupe_key?: string } | undefined = this.db.prepare('SELECT id FROM papers WHERE dedupe_key = ?').get(key) as { id: string; dedupe_key?: string } | undefined
        // Metadata may reveal a DOI after an earlier Scholar link supplied only a title.
        // Reconcile the new DOI identity with that title-keyed row before inserting.
        if (!row) {
          row = this.db.prepare('SELECT id, dedupe_key FROM papers WHERE dedupe_key = ?').get('title:' + normalizePaperTitle(candidate.title)) as { id: string; dedupe_key: string } | undefined
          if (row && doi && row.dedupe_key !== key) this.db.prepare('UPDATE papers SET dedupe_key = ?, doi = ?, updated_at = ? WHERE id = ?').run(key, doi, iso(), row.id)
        }
        const id = row?.id ?? randomUUID()
        const now = iso()
        if (!row) {
          this.db.prepare(`INSERT INTO papers(id, dedupe_key, title, discovered_from, url, doi, authors_json,
            corresponding_authors_json, publication_type,
            type, matched_author, cited_paper_title, target_author, email_snippet,
            evidence_scope, sources_json, metadata_errors_json, analysis_status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'metadata', '[]', '[]', 'pending', ?, ?)`)
            .run(id, key, candidate.title, candidate.discoveredFrom ?? 'scholar-alerts', candidate.url, doi ?? null,
              json(candidate.authors ?? []), json(candidate.correspondingAuthors ?? []), candidate.publicationType ?? 'unknown',
              candidate.type ?? null, candidate.matched_author ?? null,
              candidate.cited_paper_title ?? null, candidate.target_author ?? null, candidate.emailSnippet ?? null, now, now)
          this.db.prepare(`INSERT INTO jobs(id, paper_id, kind, status, attempt, max_attempts,
            next_attempt_at, lease_until, created_at, updated_at)
            VALUES (?, ?, 'analysis', 'pending', 0, ?, 0, 0, ?, ?)`)
            .run(randomUUID(), id, maxAttempts, now, now)
        } else if (candidate.type || candidate.authors?.length || candidate.emailSnippet) {
          const existing = this.getPaper(id)!
          const type = existing.type === 'authored' ? 'authored' : candidate.type ?? existing.type
          this.db.prepare(`UPDATE papers SET authors_json = ?, type = ?, matched_author = ?,
            cited_paper_title = ?, target_author = ?, email_snippet = ?, updated_at = ? WHERE id = ?`)
            .run(json(candidate.authors?.length ? candidate.authors : existing.authors), type ?? null,
              (type === 'authored' ? candidate.matched_author ?? existing.matched_author : null) ?? null,
              candidate.cited_paper_title ?? existing.cited_paper_title ?? null,
              candidate.target_author ?? existing.target_author ?? null,
              candidate.emailSnippet && candidate.emailSnippet.length > (existing.emailSnippet?.length ?? 0) ? candidate.emailSnippet : existing.emailSnippet ?? null,
              now, id)
        }
        if (messageId !== undefined) this.db.prepare('INSERT OR IGNORE INTO message_papers(message_id, paper_id, position) VALUES (?, ?, ?)')
          .run(messageId, id, position)
        row = { id }
        output.push(this.getPaper(id)!)
      }
      return output
    })
  }

  updateMetadata(paperId: string, metadata: ScholarMetadata): void {
    // COALESCE keeps a locally uploaded full text when a later metadata refresh
    // only returns an abstract; the application re-asserts evidenceScope in that case.
    this.db.prepare(`UPDATE papers SET title = ?, url = ?, doi = ?, authors_json = ?, corresponding_authors_json = ?,
      publication_type = ?, journal = ?, published_at = ?, abstract = ?, full_text = COALESCE(?, full_text),
      evidence_scope = ?, full_text_source_json = COALESCE(?, full_text_source_json),
      full_text_attempts_json = ?, email_snippet = COALESCE(?, email_snippet), sources_json = ?,
      metadata_errors_json = ?, updated_at = ? WHERE id = ?`)
      .run(metadata.title, metadata.url, metadata.doi ?? null, json(metadata.authors),
        json(metadata.correspondingAuthors ?? []), metadata.publicationType ?? 'unknown', metadata.journal ?? null,
        metadata.publishedAt ?? null, metadata.abstract ?? null, metadata.fullText ?? null,
        metadata.evidenceScope, metadata.fullTextSource ? json(metadata.fullTextSource) : null,
        json(metadata.fullTextAttempts ?? []), metadata.emailSnippet ?? null,
        json(metadata.sources), json(metadata.metadataErrors), iso(), paperId)
  }

  /** Attach a locally parsed PDF (or any user-supplied full text) and mark it as full evidence. */
  applyFullText(paperId: string, input: {
    fullText: string; source: ScholarFullTextSource; attempts: ScholarFullTextAttempt[]; localPdfPath?: string
  }): void {
    const result = this.db.prepare(`UPDATE papers SET full_text = ?, evidence_scope = 'fulltext',
      full_text_source_json = ?, full_text_attempts_json = ?, local_pdf_path = COALESCE(?, local_pdf_path),
      updated_at = ? WHERE id = ?`)
      .run(input.fullText, json(input.source), json(input.attempts), input.localPdfPath ?? null, iso(), paperId)
    if (!Number(result.changes)) throw new Error('Unknown paper')
  }

  getLocalPdfPath(paperId: string): string | undefined {
    const row = this.db.prepare('SELECT local_pdf_path FROM papers WHERE id = ?').get(paperId) as { local_pdf_path?: string } | undefined
    return text(row?.local_pdf_path)
  }

  /**
   * An upload may land while the analysis job is already running. Mark the paper
   * so completeAnalysis re-queues it instead of silently analysing stale text.
   */
  requestReanalysisAfterRun(paperId: string): boolean {
    const job = this.db.prepare("SELECT status FROM jobs WHERE paper_id = ? AND kind = 'analysis'").get(paperId) as { status: string } | undefined
    if (!job) throw new Error('Missing paper analysis job')
    if (!['pending', 'running', 'retry'].includes(job.status)) return false
    this.db.prepare('UPDATE papers SET reanalysis_requested = 1, updated_at = ? WHERE id = ?').run(iso(), paperId)
    return job.status === 'running'
  }

  attachSession(jobId: string, sessionId: string): void {
    this.db.prepare('UPDATE jobs SET session_id = ?, updated_at = ? WHERE id = ?').run(sessionId, iso(), jobId)
    const job = this.getJob(jobId)
    if (job.paperId) this.db.prepare('UPDATE papers SET analysis_session_id = ?, updated_at = ? WHERE id = ?').run(sessionId, iso(), job.paperId)
  }

  completeAnalysis(paperId: string, analysis: ScholarAnalysis, sessionId?: string, publicationType?: 'review'): void {
    this.transaction(() => {
      this.db.prepare(`UPDATE papers SET analysis_json = ?, analysis_status = 'done', analysis_session_id = ?,
        publication_type = COALESCE(?, publication_type), last_error = NULL, updated_at = ? WHERE id = ?`)
        .run(json(analysis), sessionId ?? null, publicationType ?? null, iso(), paperId)
      const row = this.db.prepare('SELECT reanalysis_requested FROM papers WHERE id = ?').get(paperId) as { reanalysis_requested?: number } | undefined
      if (Number(row?.reanalysis_requested) === 1) {
        // A PDF arrived while this analysis was running: keep the fresh result
        // but queue one more pass over the new full text.
        this.db.prepare(`UPDATE papers SET reanalysis_requested = 0, analysis_status = 'pending', updated_at = ? WHERE id = ?`)
          .run(iso(), paperId)
        this.db.prepare(`UPDATE jobs SET status = 'pending', attempt = 0, next_attempt_at = 0, lease_until = 0,
          last_error = NULL, session_id = ?, updated_at = ? WHERE paper_id = ? AND kind = 'analysis'`)
          .run(sessionId ?? null, iso(), paperId)
        return
      }
      this.db.prepare(`UPDATE jobs SET status = 'done', lease_until = 0, session_id = ?, last_error = NULL,
        updated_at = ? WHERE paper_id = ? AND kind = 'analysis'`).run(sessionId ?? null, iso(), paperId)
    })
  }

  failJob(jobId: string, reason: unknown, now = Date.now()): { retryAt?: number } {
    return this.transaction(() => {
      const job = this.getJob(jobId)
      const message = reason instanceof Error ? reason.message.slice(0, 2000) : String(reason).slice(0, 2000)
      const retry = job.attempt < job.maxAttempts
      const retryAt = retry ? now + Math.min(300_000, 1000 * 2 ** Math.max(0, job.attempt - 1)) : undefined
      this.db.prepare(`UPDATE jobs SET status = ?, next_attempt_at = ?, lease_until = 0,
        last_error = ?, updated_at = ? WHERE id = ?`)
        .run(retry ? 'retry' : 'failed', retryAt ?? now, message, iso(), jobId)
      if (job.paperId) this.db.prepare('UPDATE papers SET analysis_status = ?, last_error = ?, updated_at = ? WHERE id = ?')
        .run(retry ? 'retry' : 'failed', message, iso(), job.paperId)
      if (job.messageId) this.db.prepare('UPDATE messages SET status = ?, last_error = ?, updated_at = ? WHERE id = ?')
        .run(retry ? 'retry' : 'failed', message, iso(), job.messageId)
      return { retryAt }
    })
  }

  reanalyze(paperId: string, preferences: ScholarPreferences): { queued: boolean; status: ScholarJob['status'] } {
    if (!this.getPaper(paperId)) throw new Error('Unknown paper')
    return this.transaction(() => {
      const row = this.db.prepare("SELECT id, status FROM jobs WHERE paper_id = ? AND kind = 'analysis'").get(paperId) as { id: string; status: ScholarJob['status'] } | undefined
      if (!row) throw new Error('Missing paper analysis job')
      if (['pending', 'running', 'retry'].includes(row.status)) return { queued: false, status: row.status }
      this.db.prepare(`UPDATE jobs SET status = 'pending', attempt = 0, max_attempts = ?,
        next_attempt_at = 0, lease_until = 0, last_error = NULL, session_id = NULL, updated_at = ?
        WHERE paper_id = ? AND kind = 'analysis'`).run(preferences.maxAttempts, iso(), paperId)
      this.db.prepare(`UPDATE papers SET analysis_status = 'pending', last_error = NULL, updated_at = ? WHERE id = ?`)
        .run(iso(), paperId)
      return { queued: true, status: 'pending' as const }
    })
  }

  setRead(paperId: string, read: boolean): void {
    const result = this.db.prepare('UPDATE papers SET read_at = ?, updated_at = ? WHERE id = ?')
      .run(read ? iso() : null, iso(), paperId)
    if (!Number(result.changes)) throw new Error('Unknown paper')
  }

  setFavorite(paperId: string, favorite: boolean): void {
    const result = this.db.prepare('UPDATE papers SET favorite = ?, updated_at = ? WHERE id = ?')
      .run(favorite ? 1 : 0, iso(), paperId)
    if (!Number(result.changes)) throw new Error('Unknown paper')
  }

  dismissPaper(paperId: string): ScholarPaper {
    const now = iso()
    const result = this.db.prepare('UPDATE papers SET dismissed = 1, dismissed_at = ?, updated_at = ? WHERE id = ?').run(now, now, paperId)
    if (!Number(result.changes)) throw new Error('Unknown paper')
    return this.getPaper(paperId)!
  }

  restorePaper(paperId: string): ScholarPaper {
    const result = this.db.prepare('UPDATE papers SET dismissed = 0, dismissed_at = NULL, updated_at = ? WHERE id = ?').run(iso(), paperId)
    if (!Number(result.changes)) throw new Error('Unknown paper')
    return this.getPaper(paperId)!
  }

  savePaperNote(paperId: string, value: string): ScholarPaper {
    if (typeof value !== 'string') throw new Error('Paper note must be text')
    const note = value.trim()
    if (note.length > 10_000) throw new Error('Paper note is limited to 10000 characters')
    const now = iso()
    const result = this.db.prepare('UPDATE papers SET note = ?, note_updated_at = ?, updated_at = ? WHERE id = ?')
      .run(note || null, note ? now : null, now, paperId)
    if (!Number(result.changes)) throw new Error('Unknown paper')
    return this.getPaper(paperId)!
  }

  private rememberDeletion(paper: ScholarPaper, deletedAt: string): void {
    const keys = new Set([paper.dedupeKey, 'title:' + normalizePaperTitle(paper.title)])
    for (const key of keys) this.db.prepare('INSERT OR IGNORE INTO paper_tombstones(dedupe_key, title, deleted_at) VALUES (?, ?, ?)')
      .run(key, paper.title, deletedAt)
  }

  deletePaperPermanently(paperId: string): { deleted: true; dedupeKey: string } {
    return this.transaction(() => {
      const paper = this.getPaper(paperId)
      if (!paper) throw new Error('Unknown paper')
      if (!paper.dismissed) throw new Error('Paper must be in the recycle bin before permanent deletion')
      this.rememberDeletion(paper, iso())
      this.db.prepare('DELETE FROM papers WHERE id = ?').run(paperId)
      return { deleted: true, dedupeKey: paper.dedupeKey }
    })
  }

  clearTrash(): { deleted: number } {
    return this.transaction(() => {
      const papers = (this.db.prepare('SELECT * FROM papers WHERE dismissed = 1').all() as unknown as Record<string, unknown>[]).map(row => this.paper(row))
      const now = iso()
      for (const paper of papers) this.rememberDeletion(paper, now)
      const result = this.db.prepare('DELETE FROM papers WHERE dismissed = 1').run()
      return { deleted: Number(result.changes) }
    })
  }

  hasTombstone(dedupeKey: string): boolean {
    return this.db.prepare('SELECT 1 AS present FROM paper_tombstones WHERE dedupe_key = ?').get(dedupeKey) !== undefined
  }

  setCorrespondingAuthors(paperId: string, authors: string[]): void {
    const result = this.db.prepare('UPDATE papers SET corresponding_authors_json = ?, updated_at = ? WHERE id = ?')
      .run(json(authors), iso(), paperId)
    if (!Number(result.changes)) throw new Error('Unknown paper')
  }

  findPaper(candidate: ScholarPaperCandidate & { doi?: string }): ScholarPaper | undefined {
    const key = paperDedupeKey(candidate)
    const exact = this.db.prepare('SELECT * FROM papers WHERE dedupe_key = ?').get(key) as Record<string, unknown> | undefined
    if (exact) return this.paper(exact)
    if (key.startsWith('doi:')) {
      const byTitle = this.db.prepare('SELECT * FROM papers WHERE dedupe_key = ?').get('title:' + normalizePaperTitle(candidate.title)) as Record<string, unknown> | undefined
      if (byTitle) return this.paper(byTitle)
    }
    return undefined
  }

  getPaper(id: string): ScholarPaper | undefined {
    const row = this.db.prepare('SELECT * FROM papers WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? this.paper(row) : undefined
  }

  private paper(row: Record<string, unknown>): ScholarPaper {
    return {
      id: String(row.id), dedupeKey: String(row.dedupe_key), title: String(row.title),
      discoveredFrom: row.discovered_from === 'manual' ? 'manual' : 'scholar-alerts', url: String(row.url),
      doi: text(row.doi), authors: object<string[]>(row.authors_json, []),
      correspondingAuthors: object<string[]>(row.corresponding_authors_json, []),
      publicationType: row.publication_type === 'review' || row.publication_type === 'research' ? row.publication_type : 'unknown',
      type: row.type === 'authored' || row.type === 'citing' ? row.type : undefined,
      matched_author: text(row.matched_author), cited_paper_title: text(row.cited_paper_title),
      target_author: text(row.target_author),
      journal: text(row.journal), publishedAt: text(row.published_at), abstract: text(row.abstract),
      fullText: text(row.full_text), evidenceScope: row.evidence_scope as ScholarPaper['evidenceScope'],
      fullTextSource: row.full_text_source_json ? object<ScholarFullTextSource | undefined>(row.full_text_source_json, undefined) : undefined,
      fullTextAttempts: object<ScholarFullTextAttempt[]>(row.full_text_attempts_json, []),
      localPdfPath: text(row.local_pdf_path), emailSnippet: text(row.email_snippet),
      sources: object(row.sources_json, []), metadataErrors: object(row.metadata_errors_json, []),
      analysis: row.analysis_json ? object(row.analysis_json, undefined) : undefined,
      analysisStatus: row.analysis_status as ScholarPaper['analysisStatus'],
      analysisSessionId: text(row.analysis_session_id), lastError: text(row.last_error),
      readAt: text(row.read_at), favorite: Number(row.favorite) === 1,
      dismissed: Number(row.dismissed) === 1, dismissedAt: text(row.dismissed_at),
      note: text(row.note), noteUpdatedAt: text(row.note_updated_at),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    }
  }

  listPapers(query: ScholarPaperQuery = {}): { items: ScholarPaper[]; total: number } {
    const where: string[] = []
    const params: Array<string | number> = []
    where.push('dismissed = ?')
    params.push(query.dismissed === true ? 1 : 0)
    const search = String(query.search ?? '').trim().slice(0, 200)
    if (search) {
      where.push("(title LIKE ? OR journal LIKE ? OR abstract LIKE ? OR authors_json LIKE ? OR doi LIKE ? OR note LIKE ?)")
      const needle = `%${search}%`
      params.push(needle, needle, needle, needle, needle, needle)
    }
    if (query.favorite) where.push('favorite = 1')
    if (query.unread) where.push('read_at IS NULL')
    if (query.eligibleOnly) where.push("type IN ('authored', 'citing')")
    if (query.status && ['pending', 'running', 'retry', 'done', 'failed'].includes(query.status)) {
      where.push('analysis_status = ?'); params.push(query.status)
    }
    const limit = Math.min(100, Math.max(1, Math.trunc(query.limit ?? 50) || 50))
    const offset = Math.min(100_000, Math.max(0, Math.trunc(query.offset ?? 0) || 0))
    const clause = where.length ? ' WHERE ' + where.join(' AND ') : ''
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS count FROM papers${clause}`).get(...params) as { count: number }).count)
    const order = query.sort === 'dismissed'
      ? 'ORDER BY dismissed_at DESC, updated_at DESC, id ASC'
      : query.sort === 'author'
      ? `ORDER BY CASE WHEN json_array_length(authors_json) = 0 THEN 1 ELSE 0 END ASC,
        json_extract(authors_json, '$[0]') COLLATE NOCASE ASC, published_at DESC, id ASC`
      : 'ORDER BY updated_at DESC, created_at DESC'
    const rows = this.db.prepare(`SELECT * FROM papers${clause} ${order} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as Record<string, unknown>[]
    return { items: rows.map(row => this.paper(row)), total }
  }

  getMessage(id: string): ScholarMessage | undefined {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!row) return undefined
    const paperIds = this.db.prepare('SELECT paper_id FROM message_papers WHERE message_id = ? ORDER BY position').all(id)
      .map(value => String((value as { paper_id: string }).paper_id))
    return {
      id: String(row.id), eventId: String(row.event_id), account: String(row.account), folder: String(row.folder),
      uid: /^\d+$/.test(String(row.uid)) ? Number(row.uid) : String(row.uid), uidValidity: Number(row.uid_validity),
      sender: String(row.sender), subject: String(row.subject), date: text(row.date),
      status: row.status as ScholarMessage['status'], lastError: text(row.last_error), paperIds,
    }
  }

  recentMessages(limit = 20): ScholarMessage[] {
    const rows = this.db.prepare('SELECT id FROM messages ORDER BY updated_at DESC LIMIT ?').all(Math.min(50, Math.max(1, limit)))
    return (rows as unknown as Array<{id: string}>).map(row => this.getMessage(row.id)!)
  }

  recentJobs(limit = 20): ScholarJob[] {
    const rows = this.db.prepare('SELECT id FROM jobs ORDER BY updated_at DESC LIMIT ?').all(Math.min(100, Math.max(1, limit)))
    return (rows as unknown as Array<{id: string}>).map(row => this.getJob(row.id))
  }

  snapshot(): ScholarStoreSnapshot {
    const scalar = (sql: string): number => Number((this.db.prepare(sql).get() as { count: number }).count)
    const jobs: Record<string, number> = {}
    for (const row of this.db.prepare('SELECT status, COUNT(*) AS count FROM jobs GROUP BY status').all() as unknown as Array<{status: string; count: number}>) jobs[row.status] = Number(row.count)
    const error = this.db.prepare(`SELECT last_error FROM (
      SELECT last_error, updated_at FROM messages WHERE last_error IS NOT NULL
      UNION ALL SELECT last_error, updated_at FROM papers WHERE last_error IS NOT NULL
    ) ORDER BY updated_at DESC LIMIT 1`).get()
    return {
      papers: scalar('SELECT COUNT(*) AS count FROM papers WHERE dismissed = 0'),
      unread: scalar('SELECT COUNT(*) AS count FROM papers WHERE read_at IS NULL AND dismissed = 0'),
      favorites: scalar('SELECT COUNT(*) AS count FROM papers WHERE favorite = 1 AND dismissed = 0'), jobs,
      lastError: text(error?.last_error),
    }
  }
}
