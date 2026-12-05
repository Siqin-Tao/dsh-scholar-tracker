import type { EmailArrivalEvent } from '../mail-consumers.js'
import type { EmailReadResult } from '../types.js'

export const SCHOLAR_CONSUMER_ID = 'google-scholar-alerts'
export const SCHOLAR_SENDER = 'scholaralerts-noreply@google.com'
export const SCHOLAR_ROUTE = '/api/dsh-email/scholar'
export const SCHOLAR_WORKBENCH_ID = 'dsh-email.scholar'

export interface ScholarHostConfig {
  /** Persist preferences and consume matching Scholar arrivals. */
  enabled?: boolean
  /** Replace the ordinary email workbench with the research workbench. */
  workbench?: boolean
  /** Optional override; DSH defaults to the active profile's Scholar data directory. */
  followedAuthorsPath?: string
  /** Optional override; DSH defaults to the active profile's Scholar data directory. */
  ignoredAuthorsPath?: string
  /** Initial defaults only; user edits live in the Scholar SQLite database. */
  defaults?: Partial<ScholarPreferences>
}

/**
 * metadata = only a verified title/identifier; snippet = only the Scholar alert
 * text; abstract = a public abstract; fulltext = an actually acquired document.
 */
export type EvidenceScope = 'metadata' | 'snippet' | 'abstract' | 'fulltext'

/** One concrete free-full-text attempt, successful or not, shown in the UI. */
export interface ScholarFullTextAttempt {
  source: string
  url?: string
  ok: boolean
  note: string
  at: string
}

/** Human-readable provenance of an acquired full text. */
export interface ScholarFullTextSource {
  provider: string
  label: string
  url?: string
  license?: string
  chars?: number
  truncated?: boolean
}
export type PaperAnalysisStatus = 'pending' | 'running' | 'retry' | 'done' | 'failed'

export type ScholarAlertPaperType = 'authored' | 'citing'
export type ScholarPublicationType = 'review' | 'research' | 'unknown'

export interface ScholarPaperCandidate {
  title: string
  url: string
  /** Optional DOI already known from the alert or a previous lookup. */
  doi?: string
  /** Email-derived byline authors; metadata enrichment may later replace them. */
  authors?: string[]
  /** Explicitly flagged corresponding authors from public metadata. */
  correspondingAuthors?: string[]
  publicationType?: ScholarPublicationType
  /** Manual imports remain untyped; alert emails must pass the strict classifier. */
  type?: ScholarAlertPaperType
  matched_author?: string
  cited_paper_title?: string
  target_author?: string
  /** Manual means an explicit user import, never a background mailbox trigger. */
  discoveredFrom?: 'scholar-alerts' | 'manual'
  /** Sanitized Scholar-alert body text; only used when no public abstract exists. */
  emailSnippet?: string
}

export interface ScholarSource {
  provider: string
  url: string
  retrievedAt: string
  fields: string[]
  note?: string
}

export interface ScholarAnalysis {
  oneSentence: string
  background: string
  scientificQuestion: string
  findings: string[]
  methodsAndEvidence: string[]
  innovations: string[]
  limitations: string[]
  relevance: string
  experimentIdeas: string[]
  tags: string[]
  relevanceScore: number
}

export interface ScholarPaper extends ScholarPaperCandidate {
  id: string
  dedupeKey: string
  doi?: string
  authors: string[]
  correspondingAuthors: string[]
  publicationType: ScholarPublicationType
  journal?: string
  publishedAt?: string
  abstract?: string
  fullText?: string
  evidenceScope: EvidenceScope
  /** Which free-full-text route actually produced fullText. */
  fullTextSource?: ScholarFullTextSource
  /** Every route that was tried, including failures, for honest evidence display. */
  fullTextAttempts: ScholarFullTextAttempt[]
  /** Local copy of a user-uploaded PDF; never leaves this machine. */
  localPdfPath?: string
  sources: ScholarSource[]
  metadataErrors: string[]
  analysis?: ScholarAnalysis
  analysisStatus: PaperAnalysisStatus
  analysisSessionId?: string
  lastError?: string
  readAt?: string
  favorite: boolean
  dismissed?: boolean
  dismissedAt?: string
  note?: string
  noteUpdatedAt?: string
  createdAt: string
  updatedAt: string
}

export interface ScholarPreferences {
  enabled: boolean
  account: string
  folder: string
  senders: string[]
  researchDirections: string
  keywords: string
  analysisPrompt: string
  analysisLanguage: 'zh-CN' | 'en'
  modelProvider: string
  modelId: string
  relevanceRubric: string
  reportDir: string
  pollSeconds: number
  maxPapersPerEmail: number
  analysisTimeoutSeconds: number
  maxAttempts: number
  metadataContact: string
  /** Optional user-supplied contact for compliant Unpaywall requests. */
  unpaywallEmail: string
}

export interface ScholarEnvelope extends Pick<EmailArrivalEvent,
  'eventId' | 'account' | 'folder' | 'uid' | 'uidValidity' | 'sender' | 'subject' | 'date' | 'hasAttachments'> {}

export interface ScholarMessage {
  id: string
  eventId: string
  account: string
  folder: string
  uid: number | string
  uidValidity: number
  sender: string
  subject: string
  date?: string
  status: 'pending' | 'processing' | 'done' | 'retry' | 'failed' | 'ignored'
  lastError?: string
  paperIds: string[]
}

export interface ScholarJob {
  id: string
  messageId?: string
  paperId?: string
  kind: 'message' | 'analysis'
  status: 'pending' | 'running' | 'retry' | 'done' | 'failed'
  attempt: number
  maxAttempts: number
  nextAttemptAt: number
  leaseUntil: number
  lastError?: string
  sessionId?: string
  createdAt: string
  updatedAt: string
}

export type ScholarMail = Pick<EmailReadResult, 'text' | 'rich' | 'from' | 'uidValidity' | 'truncated'> & Partial<Pick<EmailReadResult, 'subject' | 'date'>>
export interface ScholarMailReader {
  read(account: string, uid: number | string, folder: string, signal?: AbortSignal,
    options?: { markRead?: boolean }): Promise<ScholarMail>
}

export interface ScholarMetadata extends ScholarPaperCandidate {
  doi?: string
  authors: string[]
  correspondingAuthors: string[]
  publicationType: ScholarPublicationType
  journal?: string
  publishedAt?: string
  abstract?: string
  fullText?: string
  evidenceScope: EvidenceScope
  fullTextSource?: ScholarFullTextSource
  fullTextAttempts?: ScholarFullTextAttempt[]
  pmid?: string
  pmcid?: string
  sources: ScholarSource[]
  metadataErrors: string[]
}

export interface ScholarMetadataProvider {
  enrich(candidate: ScholarPaperCandidate, signal?: AbortSignal): Promise<ScholarMetadata>
}

export interface ScholarAnalysisInput {
  paper: ScholarPaper
  preferences: ScholarPreferences
  signal: AbortSignal
  sessionId: string
}

export interface ScholarAnalysisProvider {
  analyze(input: ScholarAnalysisInput): Promise<ScholarAnalysis>
}

export function analysisIdentifiesReview(analysis: Pick<ScholarAnalysis, 'oneSentence' | 'background'>): boolean {
  const text = [analysis.oneSentence, analysis.background].filter(Boolean).join(' ').trim()
  return /^(?:该|本|这)(?:篇|文)?(?:预印本)?(?:综述|述评|回顾)|this (?:review|paper reviews|article reviews)|we (?:systematically )?review/i.test(text)
}

export function normalizePaperTitle(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ')
}

export function normalizeDoi(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').replace(/[.\s]+$/, '')
  return /^10\.\d{4,9}\/[^\s<>]{1,500}$/i.test(normalized) ? normalized.toLocaleLowerCase() : undefined
}

export function paperDedupeKey(candidate: ScholarPaperCandidate & { doi?: string }): string {
  const doi = normalizeDoi(candidate.doi ?? candidate.url.match(/doi\.org\/(10\.[^\s?#]+)/i)?.[1])
  if (doi) return 'doi:' + doi
  const title = normalizePaperTitle(candidate.title)
  if (title.length < 8) throw new Error('Paper title is too short for reliable deduplication')
  return 'title:' + title
}

export function defaultScholarPreferences(host: ScholarHostConfig = {}): ScholarPreferences {
  return normalizeScholarPreferences({
    enabled: host.enabled === true,
    account: 'default', folder: 'INBOX', senders: [SCHOLAR_SENDER],
    researchDirections: '', keywords: '', analysisPrompt: '', analysisLanguage: 'zh-CN',
    modelProvider: '', modelId: '',
    relevanceRubric: '0–29：几乎无关；30–59：背景相关；60–79：有明确方法或问题关联；80–100：直接支持当前研究问题。无法判断时给出保守分数并说明依据。',
    reportDir: '', pollSeconds: 600, maxPapersPerEmail: 12,
    analysisTimeoutSeconds: 240, maxAttempts: 4, metadataContact: '', unpaywallEmail: '',
    ...(host.defaults ?? {}),
  })
}

function boundedText(value: unknown, fallback: string, max: number, label: string): string {
  if (value !== undefined && typeof value !== 'string') throw new Error(`${label} must be text`)
  const text = (value as string | undefined ?? fallback).trim()
  if (text.length > max || /[\0]/.test(text)) throw new Error(`${label} exceeds its safe length`)
  return text
}

function boundedInt(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value))) throw new Error(`${label} must be an integer`)
  const result = (value as number | undefined) ?? fallback
  if (result < min || result > max) throw new Error(`${label} must be between ${min} and ${max}`)
  return result
}

/** Whitelist editable preferences; unknown fields are rejected at the Host boundary. */
export function normalizeScholarPreferences(raw: Partial<ScholarPreferences> = {}, base?: ScholarPreferences): ScholarPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Scholar preferences must be an object')
  const allowed = new Set(['enabled', 'account', 'folder', 'senders', 'researchDirections', 'keywords', 'analysisPrompt', 'analysisLanguage', 'modelProvider', 'modelId', 'relevanceRubric', 'reportDir', 'pollSeconds', 'maxPapersPerEmail', 'analysisTimeoutSeconds', 'maxAttempts', 'metadataContact', 'unpaywallEmail'])
  for (const key of Object.keys(raw)) if (!allowed.has(key)) throw new Error(`Unknown Scholar preference: ${key}`)
  const fallback: ScholarPreferences = base ?? {
    enabled: false, account: 'default', folder: 'INBOX', senders: [SCHOLAR_SENDER], researchDirections: '', keywords: '', analysisPrompt: '', analysisLanguage: 'zh-CN', modelProvider: '', modelId: '', relevanceRubric: '', reportDir: '', pollSeconds: 600, maxPapersPerEmail: 12, analysisTimeoutSeconds: 240, maxAttempts: 4, metadataContact: '', unpaywallEmail: '',
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') throw new Error('enabled must be boolean')
  const senders = raw.senders ?? fallback.senders
  if (!Array.isArray(senders) || senders.length > 20 || senders.some(value => typeof value !== 'string' || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value))) throw new Error('senders must be a bounded list of email addresses')
  const analysisLanguage = raw.analysisLanguage ?? fallback.analysisLanguage
  if (analysisLanguage !== 'zh-CN' && analysisLanguage !== 'en') throw new Error('analysisLanguage must be zh-CN or en')
  const unpaywallEmail = boundedText(raw.unpaywallEmail, fallback.unpaywallEmail, 254, 'unpaywallEmail')
  if (unpaywallEmail && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(unpaywallEmail)) throw new Error('unpaywallEmail must be a valid email address or empty')
  return {
    enabled: raw.enabled ?? fallback.enabled,
    account: boundedText(raw.account, fallback.account, 128, 'account'),
    folder: boundedText(raw.folder, fallback.folder, 200, 'folder'),
    senders: [...new Set(senders.map(value => value.trim().toLocaleLowerCase()))],
    researchDirections: boundedText(raw.researchDirections, fallback.researchDirections, 4000, 'researchDirections'),
    keywords: boundedText(raw.keywords, fallback.keywords, 2000, 'keywords'),
    analysisPrompt: boundedText(raw.analysisPrompt, fallback.analysisPrompt, 12000, 'analysisPrompt'),
    analysisLanguage,
    modelProvider: boundedText(raw.modelProvider, fallback.modelProvider, 128, 'modelProvider'),
    modelId: boundedText(raw.modelId, fallback.modelId, 256, 'modelId'),
    relevanceRubric: boundedText(raw.relevanceRubric, fallback.relevanceRubric, 4000, 'relevanceRubric'),
    reportDir: boundedText(raw.reportDir, fallback.reportDir, 1000, 'reportDir'),
    pollSeconds: boundedInt(raw.pollSeconds, fallback.pollSeconds, 30, 3600, 'pollSeconds'),
    maxPapersPerEmail: boundedInt(raw.maxPapersPerEmail, fallback.maxPapersPerEmail, 1, 50, 'maxPapersPerEmail'),
    analysisTimeoutSeconds: boundedInt(raw.analysisTimeoutSeconds, fallback.analysisTimeoutSeconds, 30, 1800, 'analysisTimeoutSeconds'),
    maxAttempts: boundedInt(raw.maxAttempts, fallback.maxAttempts, 1, 10, 'maxAttempts'),
    metadataContact: boundedText(raw.metadataContact, fallback.metadataContact, 254, 'metadataContact'),
    unpaywallEmail,
  }
}
