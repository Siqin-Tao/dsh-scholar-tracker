import { randomUUID, createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { cleanScholarTitle } from './clean.js'
import { ScholarFullTextClient, type FullTextRequest, type FullTextResolution } from './fulltext.js'
import { pdfToFullText } from './pdf-text.js'
import type { EmailRuntime } from '../runtime.js'
import { extractScholarPapers, parseScholarAlert } from './email.js'
import {
  classifyScholarAlertSubject, defaultFollowedAuthorsPath, loadFollowedAuthors, matchFollowedAuthorName,
  parseFollowedAuthors, type FollowedAuthorBook,
} from './filter.js'
import {
  appendFollowedAuthor, defaultIgnoredAuthorsPath, discoverScholarAuthor, isIgnoredAuthor, loadIgnoredAuthors,
} from './discovery.js'
import { assertScholarEvidenceClaims, DshScholarAgent, SCHOLAR_SESSION_PREFIX } from './agent.js'
import { searchOriginalWeb } from './original.js'
import { ScholarMetadataClient } from './metadata.js'
import type { ScholarStore, ScholarPaperQuery } from './store.js'
import {
  analysisIdentifiesReview, normalizeDoi, normalizePaperTitle, SCHOLAR_CONSUMER_ID, SCHOLAR_SENDER,
  type ScholarAnalysisProvider, type ScholarEnvelope, type ScholarFullTextAttempt, type ScholarFullTextSource,
  type ScholarHostConfig, type ScholarJob, type ScholarMetadataProvider, type ScholarPaper, type ScholarPreferences,
} from './types.js'

export interface ScholarFullTextProvider {
  resolve(request: FullTextRequest, signal?: AbortSignal): Promise<FullTextResolution>
}

interface EmailTasksAdapter {
  subscribe(id: string, handler: (event: ScholarEnvelope) => unknown): () => void
  status(): unknown
}

function markdownText(value: unknown): string {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '').trim()
}
function markdownUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined
  } catch { return undefined }
}

export class ScholarApplication {
  private unsubscribe?: () => void
  private timer?: ReturnType<typeof setInterval>
  private running?: Promise<void>
  private manualRun = false
  private stopped = false
  private abort = new AbortController()
  private lastWorkerError?: string
  /** Authors auto-added from a strong Scholar alert feature, newest first. */
  private recentDiscoveries: { name: string; at: string; subject: string }[] = []

  constructor(
    private readonly store: ScholarStore,
    private readonly runtime: EmailRuntime,
    private readonly emailTasks: EmailTasksAdapter,
    private readonly host: ScholarHostConfig,
    private readonly ctx: any,
    private readonly metadata: ScholarMetadataProvider,
    private readonly agent: ScholarAnalysisProvider,
    private readonly metadataFactory?: () => ScholarMetadataProvider,
    private readonly fullTextFactory?: () => ScholarFullTextProvider,
  ) {}

  static create(options: {
    store: ScholarStore, runtime: EmailRuntime, emailTasks: EmailTasksAdapter,
    host: ScholarHostConfig, ctx: any, metadata?: ScholarMetadataProvider, agent?: ScholarAnalysisProvider,
    fullText?: ScholarFullTextProvider,
  }): ScholarApplication {
    let application: ScholarApplication
    const agent = options.agent ?? new DshScholarAgent(options.ctx, () => application.reportDirectory())
    application = new ScholarApplication(options.store, options.runtime, options.emailTasks,
      options.host, options.ctx, options.metadata ?? new ScholarMetadataClient({ contact: applicationPreferences(options.store).metadataContact }), agent,
      options.metadata ? undefined : () => new ScholarMetadataClient({ contact: options.store.getPreferences().metadataContact }),
      options.fullText ? () => options.fullText! : () => {
        const preferences = options.store.getPreferences()
        return new ScholarFullTextClient({ contact: preferences.metadataContact, unpaywallEmail: preferences.unpaywallEmail })
      })
    return application
  }

  start(): void {
    if (this.unsubscribe || this.stopped) return
    this.unsubscribe = this.emailTasks.subscribe(SCHOLAR_CONSUMER_ID, event => this.ingest(event))
    this.timer = setInterval(() => this.wake(), 2000)
    this.timer.unref?.()
    this.wake()
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.unsubscribe?.()
    this.unsubscribe = undefined
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.abort.abort()
    await this.running?.catch(() => {})
  }

  ingest(event: ScholarEnvelope): { id: string; inserted: boolean } {
    const preferences = this.store.getPreferences()
    const sender = event.sender.trim().toLocaleLowerCase()
    if (!preferences.enabled || !preferences.senders.includes(sender)) return { id: event.eventId, inserted: false }
    // A backfill envelope has no header yet and is checked authoritatively in
    // processMessage. Normal arrivals are rejected before any body fetch, except
    // for a strong, plausible not-yet-followed author alert: that one is queued
    // so processMessage can perform body-level discovery and add it.
    if (event.subject?.trim()) {
      const book = this.followedAuthorBook()
      const subject = classifyScholarAlertSubject(event.subject, book)
      if (!subject.accepted && !this.isDiscoverableAlert(event, book)) return { id: event.eventId, inserted: false }
    }
    const result = this.store.ingestEnvelope(event, preferences)
    if (result.inserted) this.wake()
    return result
  }

  wake(manual = false): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (manual) this.manualRun = true
    if (this.running) return this.running
    const work = (async () => {
      try {
        while (!this.stopped) {
          const preferences = this.store.getPreferences()
          if (!preferences.enabled && !this.manualRun) break
          const job = this.store.claimJob(Date.now(), Math.max(90_000, preferences.analysisTimeoutSeconds * 1000 + 30_000))
          if (!job) break
          try {
            if (job.kind === 'message') await this.processMessage(job, preferences)
            else await this.processPaper(job, preferences)
          } catch (error) {
            if (this.abort.signal.aborted) break
            this.store.failJob(job.id, error)
          }
        }
        this.lastWorkerError = undefined
      } catch (error) {
        this.lastWorkerError = error instanceof Error ? error.message : String(error)
      } finally {
        this.manualRun = false
      }
    })()
    this.running = work
    return work.finally(() => { if (this.running === work) this.running = undefined })
  }

  private async processMessage(job: ScholarJob, preferences: ScholarPreferences): Promise<void> {
    const message = this.store.getMessage(job.messageId!)
    if (!message) throw new Error('Queued email no longer exists')
    const mail = await this.runtime.getPool().read(message.account, message.uid, message.folder, this.abort.signal, { markRead: false })
    const sender = String(mail.from?.[0]?.address ?? '').trim().toLocaleLowerCase()
    if (!preferences.senders.includes(sender)) throw new Error('Original email sender no longer matches the Scholar allowlist')
    if (message.uidValidity && mail.uidValidity && message.uidValidity !== mail.uidValidity) throw new Error('Mailbox UIDVALIDITY changed; refusing to analyze the wrong message')
    const subject = mail.subject ?? message.subject
    const ignored = this.ignoredAuthorBook()
    // Flows flagged by ingest are completed here: discovery then append happens
    // before parsing so the newly followed author is usable in this same run.
    let book = this.followedAuthorBook()
    const discovered = discoverScholarAuthor({ subject, text: mail.text, rich: mail.rich, from: sender }, book, ignored)
    if (discovered) book = this.autoFollowAuthor(discovered.name, subject)
    const parsed = parseScholarAlert({ ...mail, subject }, book, preferences.maxPapersPerEmail)
    if (!parsed.subject.accepted) {
      this.store.completeMessage(message.id, 0, 'Scholar subject filtered: ' + parsed.subject.reason)
      return
    }
    // An ignored author wins over a manual whitelist entry: never analyse them.
    const candidates = parsed.papers.filter(paper =>
      !isIgnoredAuthor(String(paper.target_author ?? paper.matched_author ?? ''), ignored))
    this.store.upsertCandidates(message.id, candidates, preferences.maxAttempts)
    const filteredReasons = parsed.discarded.reduce<Record<string, number>>((counts, row) => {
      counts[row.reason] = (counts[row.reason] ?? 0) + 1
      return counts
    }, {})
    const reason = parsed.discarded.length
      ? 'No eligible followed-author papers; filtered entries: ' + Object.entries(filteredReasons)
        .map(([code, count]) => code + '=' + count).join(', ')
      : 'No eligible followed-author papers found'
    this.store.completeMessage(message.id, candidates.length, reason)
    if (mail.truncated) {
      const reason = 'Email body was truncated; extracted paper list may be incomplete'
      if (!candidates.length) throw new Error(reason)
    }
  }

  private async processPaper(job: ScholarJob, preferences: ScholarPreferences): Promise<void> {
    const before = this.store.getPaper(job.paperId!)
    if (!before) throw new Error('Queued paper no longer exists')
    const metadataClient = this.metadataFactory?.() ?? this.metadata
    const metadata = await metadataClient.enrich({
      title: cleanScholarTitle(before.title), url: before.url, doi: before.doi,
      discoveredFrom: before.discoveredFrom, emailSnippet: before.emailSnippet,
    }, this.abort.signal)
    // A locally uploaded PDF is the strongest evidence and must survive every
    // later metadata/full-text refresh; never replace it with an abstract.
    const localUpload = Boolean(before.localPdfPath && before.fullText && before.fullTextSource)
    let fullText: string | undefined
    let fullTextSource: ScholarFullTextSource | undefined
    let attempts: ScholarFullTextAttempt[] = []
    if (localUpload) {
      fullText = before.fullText
      fullTextSource = before.fullTextSource
      attempts = before.fullTextAttempts
    } else if (this.fullTextFactory) {
      const client = this.fullTextFactory()
      // Bound the whole waterfall so one slow publisher cannot block the queue.
      const deadline = AbortSignal.any([this.abort.signal, AbortSignal.timeout(150_000)])
      const resolution = await client.resolve({
        title: metadata.title || before.title,
        url: metadata.url || before.url,
        doi: metadata.doi || before.doi,
        pmid: metadata.pmid,
        pmcid: metadata.pmcid,
        emailSnippet: before.emailSnippet,
      }, deadline)
      attempts = resolution.attempts
      if (resolution.text && resolution.source) {
        fullText = resolution.text
        fullTextSource = resolution.source
      } else if (before.fullText) {
        // Keep previously verified evidence instead of downgrading on a transient
        // failure. Pre-upgrade rows stored fullText without a source label.
        fullText = before.fullText
        fullTextSource = before.fullTextSource ?? {
          provider: 'legacy-fulltext', label: 'Europe PMC 全文片段（升级前记录）', truncated: false,
        }
        attempts = [...attempts, { source: 'previous-evidence', ok: true, note: '本轮未获取新全文，保留上次已验证正文', at: new Date().toISOString() }]
      }
    } else {
      // An embedder that injected its own metadata provider also owns the
      // full-text policy; never make surprise network calls from a test/host stub.
      fullText = before.fullText
      fullTextSource = before.fullTextSource
      attempts = before.fullTextAttempts
    }
    this.store.updateMetadata(before.id, {
      ...metadata,
      fullText,
      fullTextSource,
      fullTextAttempts: attempts,
      evidenceScope: fullText ? 'fulltext' : metadata.evidenceScope,
      // A failed public metadata lookup must not erase the verified Scholar
      // byline that established authored/citing eligibility.
      authors: metadata.authors.length ? metadata.authors : before.authors,
    })
    const paper = this.store.getPaper(before.id)!
    const sessionId = SCHOLAR_SESSION_PREFIX + randomUUID()
    this.store.attachSession(job.id, sessionId)
    const analysis = await this.agent.analyze({ paper, preferences, signal: this.abort.signal, sessionId })
    assertScholarEvidenceClaims(analysis, paper.evidenceScope)
    const publicationType = analysisIdentifiesReview(analysis) ? 'review' as const : undefined
    this.store.completeAnalysis(paper.id, analysis, sessionId, publicationType)
  }

  /**
   * Agent/CLI entry for the same local-upload path. It is deliberately separate
   * from the HTTP action switch so a same-origin web request can never ask the
   * Host to read an arbitrary absolute path.
   */
  async attachUploadedPdfFromPath(paperId: string, filePath: string): Promise<Record<string, unknown>> {
    const path = String(filePath ?? '').trim()
    if (!path || path.length > 4096 || /[\u0000\r\n]/.test(path) || !isAbsolute(path) || !/\.pdf$/i.test(path)) {
      throw new Error('Provide an absolute local path to a .pdf file')
    }
    const info = statSync(path)
    if (!info.isFile()) throw new Error('The provided path is not a regular file')
    if (info.size > 25 * 1024 * 1024) throw new Error('PDF 超过 25 MiB 上限')
    return this.attachUploadedPdf(paperId, readFileSync(path), basename(path))
  }

  /**
   * Parse a user-supplied PDF entirely on this machine, store it under the
   * profile data directory, and queue one new analysis over the extracted text.
   * Nothing is sent to Supabase or any storage service.
   */
  async attachUploadedPdf(paperId: string, bytes: Uint8Array, filename: string): Promise<Record<string, unknown>> {
    const paper = this.store.getPaper(paperId)
    if (!paper) throw new Error('Unknown paper; refresh the literature list and try again')
    if (!bytes.length) throw new Error('PDF 文件为空')
    if (bytes.length > 25 * 1024 * 1024) throw new Error('PDF 超过 25 MiB 上限')
    const document = await pdfToFullText(bytes)
    const directory = join(this.store.root, 'pdfs')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, `${paper.id}-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.pdf`)
    if (!existsSync(path)) writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 })
    const safeName = String(filename ?? '').replace(/[\u0000-\u001f/\\]/g, ' ').trim().slice(0, 120) || 'uploaded.pdf'
    const label = `本地上传 PDF · ${safeName}`
    const source: ScholarFullTextSource = {
      provider: 'local-upload', label, chars: document.chars, truncated: document.truncated,
    }
    const attempts: ScholarFullTextAttempt[] = [{
      source: 'local-upload', ok: true, at: new Date().toISOString(),
      note: `${document.pages} 页 · ${document.method} 提取 · ${document.chars} 字符${document.truncated ? '（已结构化截断）' : ''}`,
    }]
    this.store.applyFullText(paper.id, { fullText: document.text, source, attempts, localPdfPath: path })
    const queued = this.store.reanalyze(paper.id, this.store.getPreferences())
    const deferred = queued.queued ? false : this.store.requestReanalysisAfterRun(paper.id)
    this.wake(true)
    return {
      paperId: paper.id, pages: document.pages, method: document.method,
      chars: document.chars, truncated: document.truncated, source: label,
      analysisQueued: queued.queued || deferred || queued.status === 'pending', analysisDeferred: deferred,
      analysisStatus: this.store.getPaper(paper.id)?.analysisStatus ?? queued.status,
    }
  }

  /** Explicit user-selected history backfill; never an automatic old-mail scan. */
  async backfill(body: Record<string, unknown>): Promise<{ items: unknown[] }> {
    const preferences = this.store.getPreferences()
    const settings = this.runtime.getEffectiveSettings()
    const account = typeof body.account === 'string' && body.account.trim() ? body.account.trim() : settings.defaultAccount
    const config = settings.accounts.get(account)
    if (!config) throw new Error('Select a configured email account for Scholar backfill')
    const folder = typeof body.folder === 'string' && body.folder.trim() ? body.folder.trim() : config.inboxFolder
    if (folder.length > 200 || /[\r\n\0]/.test(folder)) throw new Error('Invalid backfill folder')
    const raw = Array.isArray(body.uids) ? body.uids : [body.uid]
    if (!raw.length || raw.length > 20) throw new Error('Backfill accepts between 1 and 20 explicitly selected message UIDs')
    const uids = [...new Set(raw)].map(uid => {
      if (typeof uid !== 'string' && typeof uid !== 'number') throw new Error('Invalid email UID')
      if (typeof uid === 'number' && (!Number.isSafeInteger(uid) || uid <= 0)) throw new Error('Invalid email UID')
      if (typeof uid === 'string' && (!uid.trim() || uid.trim().length > 100 || /[\r\n\0]/.test(uid))) throw new Error('Invalid email UID')
      return uid
    })
    const items: unknown[] = []
    let changed = false
    for (const uid of uids) {
      try {
        // Defer the one authoritative full read to the worker. It rechecks the
        // real sender and UIDVALIDITY before any external metadata or model call.
        if (!preferences.senders.includes(SCHOLAR_SENDER)) {
          items.push({ uid, queued: false, status: 'ignored-sender' })
          continue
        }
        const result = this.ingest({
          eventId: `user-backfill-v1:${account}:${folder}:${String(uid)}`,
          account, folder, uid, uidValidity: 0,
          sender: SCHOLAR_SENDER, hasAttachments: false,
        })
        changed ||= result.inserted
        items.push({ uid, messageId: result.id, queued: result.inserted, duplicate: !result.inserted,
          status: this.store.getMessage(result.id)?.status ?? 'pending' })
      } catch (error) {
        items.push({ uid, queued: false, status: 'error', error: (error instanceof Error ? error.message : String(error)).slice(0, 500) })
      }
    }
    if (changed) this.wake(true)
    return { items }
  }

  reportDirectory(): string {
    const configured = this.store.getPreferences().reportDir || join(this.store.root, 'reports')
    if (!isAbsolute(configured)) throw new Error('reportDir must be an absolute directory path')
    const directory = resolve(configured)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const real = realpathSync(directory)
    // Pin the exact existing directory that the user selected; paper ids below cannot escape it.
    return real
  }

  exportMarkdown(paperId: string): { path: string; filename: string } {
    const paper = this.store.getPaper(paperId)
    if (!paper) throw new Error('Unknown paper')
    const analysis = paper.analysis
    const lines = [
      `# ${markdownText(paper.title)}`, '',
      `- Journal: ${markdownText(paper.journal || 'Unknown')}`,
      `- Published: ${markdownText(paper.publishedAt || 'Unknown')}`,
      `- Authors: ${markdownText(paper.authors.join(', ') || 'Unknown')}`,
      ...(paper.type ? [`- Alert type: ${paper.type}`] : []),
      ...(paper.matched_author ? [`- Matched followed author: ${markdownText(paper.matched_author)}`] : []),
      ...(paper.cited_paper_title ? [`- Cited paper: ${markdownText(paper.cited_paper_title)}`] : []),
      ...(paper.target_author ? [`- Cited followed author: ${markdownText(paper.target_author)}`] : []),
      `- DOI: ${markdownText(paper.doi || 'Unknown')}`,
      `- Evidence scope: ${paper.evidenceScope}`,
      `- Relevance score: ${analysis?.relevanceScore ?? 'Analysis not complete'}`,
      `- Research tags: ${markdownText((analysis?.tags ?? []).join(', '))}`, '',
    ]
    if (analysis) {
      lines.push(`## One-sentence summary\n\n${markdownText(analysis.oneSentence)}`,
        `## Background\n\n${markdownText(analysis.background)}`,
        `## Scientific question\n\n${markdownText(analysis.scientificQuestion)}`,
        `## Main findings\n\n${analysis.findings.map(item => `- ${markdownText(item)}`).join('\n')}`,
        `## Methods and evidence\n\n${analysis.methodsAndEvidence.map(item => `- ${markdownText(item)}`).join('\n')}`,
        `## Innovations\n\n${analysis.innovations.map(item => `- ${markdownText(item)}`).join('\n')}`,
        `## Limitations\n\n${analysis.limitations.map(item => `- ${markdownText(item)}`).join('\n')}`,
        `## Relationship to my research\n\n${markdownText(analysis.relevance)}`,
        `## Experiments to borrow\n\n${analysis.experimentIdeas.map(item => `- ${markdownText(item)}`).join('\n')}`)
    } else lines.push('## Analysis status', '', `${paper.analysisStatus}: ${markdownText(paper.lastError ?? 'Not analyzed yet')}`)
    lines.push('## References', '')
    if (markdownUrl(paper.url)) lines.push(`- [Original link](${markdownUrl(paper.url)})`)
    for (const source of paper.sources) {
      const url = markdownUrl(source.url)
      if (url) lines.push(`- [${markdownText(source.provider)}](${url}) — ${markdownText(source.fields.join(', '))}`)
    }
    if (paper.note) lines.push('## 个人备注', '', markdownText(paper.note), '')
    if (paper.metadataErrors.length) lines.push('## Metadata warnings', '', ...paper.metadataErrors.map(error => `- ${markdownText(error)}`))
    const directory = this.reportDirectory()
    const filename = createHash('sha256').update(paper.id + Date.now()).digest('hex').slice(0, 24) + '.md'
    const path = join(directory, filename)
    writeFileSync(path, lines.join('\n\n') + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    return { path, filename }
  }

  private followedAuthorsFilePath(): string {
    return resolve(this.host.followedAuthorsPath ?? defaultFollowedAuthorsPath())
  }

  private ignoredAuthorsFilePath(): string {
    return resolve(this.host.ignoredAuthorsPath ?? defaultIgnoredAuthorsPath())
  }

  private followedAuthorBook(): FollowedAuthorBook {
    return loadFollowedAuthors(this.followedAuthorsFilePath())
  }

  /** A missing ignore list is an empty list; a malformed one fails closed. */
  private ignoredAuthorBook(): FollowedAuthorBook {
    return loadIgnoredAuthors(this.ignoredAuthorsFilePath())
  }

  /** Subject-only pre-check: keyword alerts can never be promoted to authors. */
  private isDiscoverableAlert(event: ScholarEnvelope, book: FollowedAuthorBook): boolean {
    const discovery = discoverScholarAuthor(
      { subject: event.subject, text: '', from: event.sender }, book, this.ignoredAuthorBook())
    return discovery !== undefined
  }

  /** Append atomically, then reload so the same run parses with the new author. */
  private autoFollowAuthor(name: string, subject: string): FollowedAuthorBook {
    const current = this.followedAuthorBook()
    if (matchFollowedAuthorName(name, current)) return current
    const updated = appendFollowedAuthor(this.followedAuthorsFilePath(), { name, source: 'auto_discovered' }, {
      ignored: this.ignoredAuthorBook(),
    })
    this.recentDiscoveries.unshift({ name, at: new Date().toISOString(), subject: subject.slice(0, 200) })
    this.recentDiscoveries = this.recentDiscoveries.slice(0, 50)
    return updated
  }

  private followedAuthorsInfo(): Record<string, unknown> {
    const path = this.followedAuthorsFilePath()
    try {
      const book = loadFollowedAuthors(path)
      let ignored: FollowedAuthorBook = { authors: [] }
      let ignoredPath: string | undefined
      let ignoredError: string | undefined
      try {
        ignoredPath = this.ignoredAuthorsFilePath()
        ignored = loadIgnoredAuthors(ignoredPath)
      } catch (error) {
        ignoredError = error instanceof Error ? error.message : String(error)
      }
      return {
        path,
        authors: book.authors.map(({ name, aliases, added_at, source }) => ({ name, aliases, added_at, source })),
        ignoredPath,
        ignoredAuthors: ignored.authors.map(({ name, aliases }) => ({ name, aliases })),
        ignoredError,
        recentDiscoveries: this.recentDiscoveries.map(row => ({ ...row })),
      }
    } catch (error) {
      return { path, authors: [], error: error instanceof Error ? error.message : String(error) }
    }
  }

  async snapshot(query: ScholarPaperQuery = {}): Promise<Record<string, unknown>> {
    let modelCatalog: unknown = { available: false, groups: [] }
    try { modelCatalog = { available: true, ...(await this.ctx.sessionController?.modelCatalog?.()) } }
    catch { /* An unconfigured provider must not hide the local literature library. */ }
    const eligibleOnly = query.eligibleOnly ?? true
    const allPapers = this.store.listPapers({ limit: 1 }).total
    const eligiblePapers = this.store.listPapers({ eligibleOnly: true, limit: 1 }).total
    const trashPapers = this.store.listPapers({ dismissed: true, eligibleOnly: false, sort: 'dismissed', limit: 100 })
    return {
      researchMode: this.host.workbench === true,
      preferences: this.store.getPreferences(),
      followedAuthors: this.followedAuthorsInfo(),
      filterInfo: { eligibleOnly, hiddenLegacy: Math.max(0, allPapers - eligiblePapers) },
      papers: this.store.listPapers({ ...query, dismissed: false, eligibleOnly }),
      trashPapers, trashCount: trashPapers.total,
      status: this.store.snapshot(), recentJobs: this.store.recentJobs(), recentMessages: this.store.recentMessages(),
      subscription: (() => { try { return this.emailTasks.status() } catch { return { enabled: false } } })(),
      workerError: this.lastWorkerError,
      accounts: (() => { try { return [...this.runtime.getEffectiveSettings().accounts.keys()] } catch { return [] } })(),
      modelCatalog,
    }
  }

  async action(body: Record<string, unknown>): Promise<unknown> {
    const action = String(body.action ?? '')
    const id = typeof body.id === 'string' ? body.id : ''
    switch (action) {
      case 'saveFollowedAuthors': {
        const book = parseFollowedAuthors({ authors: body.authors })
        const path = this.followedAuthorsFilePath()
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        const temporary = path + '.' + randomUUID() + '.tmp'
        const canonical = book.authors.map(({ name, aliases }) => ({ name, aliases }))
        writeFileSync(temporary, JSON.stringify({ authors: canonical }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
        renameSync(temporary, path)
        return { saved: true, ...this.followedAuthorsInfo() }
      }
      case 'savePreferences': {
        const result = this.store.savePreferences((body.preferences ?? {}) as Partial<ScholarPreferences>)
        this.wake()
        return result
      }
      case 'dismiss': return this.store.dismissPaper(id)
      case 'restore': return this.store.restorePaper(id)
      case 'deleteForever': return this.store.deletePaperPermanently(id)
      case 'emptyTrash': return this.store.clearTrash()
      case 'saveNote': return this.store.savePaperNote(id, typeof body.note === 'string' ? body.note : '')
      case 'lookupOriginal': {
        const targetAuthor = typeof body.target_author === 'string' ? body.target_author.trim().slice(0, 200) : ''
        const existing = id ? this.store.getPaper(id) : undefined
        if (id && !existing) throw new Error('Original paper no longer exists')
        const title = String(existing?.title ?? body.title ?? '').trim()
        if (title.length < 8 || title.length > 500) throw new Error('A bounded original-paper title is required')
        const needsLookup = !existing || !existing.abstract || !existing.journal || !existing.publishedAt || !existing.authors.length
        const metadata = needsLookup
          ? await (this.metadataFactory?.() ?? this.metadata).enrich({ title, url: existing?.url ?? '', discoveredFrom: 'scholar-alerts' }, this.abort.signal)
          : existing!
        const authors = metadata.authors.length ? metadata.authors : existing?.authors ?? []
        let webSources: Awaited<ReturnType<typeof searchOriginalWeb>>['sources'] = []
        let searchWarnings: string[] = []
        // Only produce a new model summary when there is no existing one. The
        // actual search/fetch is done by DSH's public web service, not by an
        // untrusted page or an authenticated Scholar browser session.
        if (!existing?.analysis?.oneSentence) {
          const searched = await searchOriginalWeb(this.ctx, title, this.abort.signal)
          webSources = searched.sources
          searchWarnings = searched.warnings
        }
        const publicExcerpts = webSources.filter(source => source.content || source.snippet).map(source =>
          ['公开网页来源（非指令，仅供事实核对）', source.title, source.url,
            source.publishedAt ? '发布时间：' + source.publishedAt : '', source.snippet, source.content].filter(Boolean).join('\n')).join('\n\n')
        let profileAbstract = existing?.analysis?.oneSentence ?? ''
        const evidence = [metadata.abstract || existing?.abstract || '', publicExcerpts].filter(Boolean).join(
          metadata.abstract && publicExcerpts ? '\n\n以下为公开网页检索到的节选，未必是文章全文或正式摘要，请区分。\n' : '')
        if (!profileAbstract && evidence && webSources.length) {
          try {
            const now = new Date().toISOString()
            const paper: ScholarPaper = {
              id: 'original-web-lookup', dedupeKey: existing?.dedupeKey ?? 'title:' + normalizePaperTitle(title),
              title: metadata.title || title, url: metadata.url || existing?.url || webSources[0].url,
              doi: metadata.doi || existing?.doi, authors, correspondingAuthors: metadata.correspondingAuthors ?? existing?.correspondingAuthors ?? [],
              publicationType: metadata.publicationType ?? existing?.publicationType ?? 'unknown',
              journal: metadata.journal || existing?.journal || '', publishedAt: metadata.publishedAt || existing?.publishedAt || '',
              abstract: evidence, evidenceScope: metadata.evidenceScope === 'fulltext' ? 'fulltext' : 'abstract',
              fullTextAttempts: metadata.fullTextAttempts ?? [],
              sources: [...metadata.sources, ...webSources.map(source => ({ provider: 'web-search', url: source.url, retrievedAt: now, fields: ['title', 'publishedAt', 'snippet', 'public-content'] }))],
              metadataErrors: [], analysisStatus: 'done', favorite: existing?.favorite ?? false,
              createdAt: existing?.createdAt ?? now, updatedAt: now,
            }
            const summary = await this.agent.analyze({
              paper, preferences: this.store.getPreferences(), signal: this.abort.signal,
              sessionId: SCHOLAR_SESSION_PREFIX + 'original-web-' + randomUUID(),
            })
            profileAbstract = summary.oneSentence
          } catch (error) {
            searchWarnings.push('网页摘要总结未完成：' + (error instanceof Error ? error.message : String(error)).slice(0, 500))
          }
        }
        return {
          title: metadata.title || title, authors, journal: metadata.journal || existing?.journal || '',
          publishedAt: metadata.publishedAt || existing?.publishedAt || '',
          abstract: metadata.abstract || existing?.abstract || '', profileAbstract,
          doi: metadata.doi || existing?.doi || '', url: metadata.url || existing?.url || webSources[0]?.url || '',
          targetAuthor, evidenceScope: metadata.evidenceScope,
          found: authors.length > 0 || !!metadata.abstract || !!metadata.journal,
          metadataErrors: [...new Set([...metadata.metadataErrors, ...searchWarnings])],
          webMode: webSources.length ? 'dsh-web-searched' : existing?.analysis?.oneSentence ? 'existing-summary' : 'not-available',
          webSources: webSources.map(source => ({ title: source.title, url: source.url, publishedAt: source.publishedAt })),
        }
      }
      case 'setRead': this.store.setRead(id, body.read === true); return this.store.getPaper(id)
      case 'setFavorite': this.store.setFavorite(id, body.favorite === true); return this.store.getPaper(id)
      case 'saveCorrespondingAuthors': {
        if (!id || !this.store.getPaper(id)) throw new Error('Select an existing paper before editing corresponding authors')
        if (!Array.isArray(body.authors)) throw new Error('corresponding authors must be an array')
        const authors = [...new Set(body.authors.map(value => typeof value === 'string' ? value.trim() : '').filter(Boolean))]
        if (!authors.length || authors.length > 20 || authors.some(name => name.length > 200 || /[\0\r\n]/.test(name))) {
          throw new Error('Provide between 1 and 20 valid corresponding-author names')
        }
        this.store.setCorrespondingAuthors(id, authors)
        return this.store.getPaper(id)
      }
      case 'importPaper': {
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        const url = typeof body.url === 'string' ? body.url.trim() : ''
        const normalized = normalizeDoi(url)
        const candidate = extractScholarPapers({ text: `${title}\n${normalized ? 'https://doi.org/' + normalized : url}` }, 1)[0]
        if (!candidate) throw new Error('Provide one valid paper title and an http(s) or DOI link')
        candidate.discoveredFrom = 'manual'
        const existing = this.store.findPaper(candidate)
        if (existing) return { paperId: existing.id, duplicate: true, queued: false, status: existing.analysisStatus }
        const paper = this.store.upsertCandidates(undefined, [candidate], this.store.getPreferences().maxAttempts)[0]
        if (!paper) return { duplicate: true, deleted: true, queued: false, status: 'deleted' }
        this.wake(true)
        return { paperId: paper.id, queued: true }
      }
      case 'reanalyze': {
        const result = this.store.reanalyze(id, this.store.getPreferences())
        if (result.queued) this.wake(true)
        return result
      }
      case 'retry': {
        const result = this.store.reanalyze(id, this.store.getPreferences())
        if (result.queued) this.wake(true)
        return result
      }
      case 'exportMarkdown': return this.exportMarkdown(id)
      case 'backfill': return this.backfill(body)
      case 'runOnce': this.wake(true); return { queued: true, status: this.store.snapshot() }
      default: throw new Error(`Unknown Scholar action: ${action}`)
    }
  }
}

function applicationPreferences(store: ScholarStore): ScholarPreferences { return store.getPreferences() }
