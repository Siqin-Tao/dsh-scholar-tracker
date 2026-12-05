import type { EmailArrivalEvent } from '../mail-consumers.js';
import type { EmailReadResult } from '../types.js';
export declare const SCHOLAR_CONSUMER_ID = "google-scholar-alerts";
export declare const SCHOLAR_SENDER = "scholaralerts-noreply@google.com";
export declare const SCHOLAR_ROUTE = "/api/dsh-email/scholar";
export declare const SCHOLAR_WORKBENCH_ID = "dsh-email.scholar";
export interface ScholarHostConfig {
    /** Persist preferences and consume matching Scholar arrivals. */
    enabled?: boolean;
    /** Replace the ordinary email workbench with the research workbench. */
    workbench?: boolean;
    /** Optional override; DSH defaults to the active profile's Scholar data directory. */
    followedAuthorsPath?: string;
    /** Optional override; DSH defaults to the active profile's Scholar data directory. */
    ignoredAuthorsPath?: string;
    /** Initial defaults only; user edits live in the Scholar SQLite database. */
    defaults?: Partial<ScholarPreferences>;
}
/**
 * metadata = only a verified title/identifier; snippet = only the Scholar alert
 * text; abstract = a public abstract; fulltext = an actually acquired document.
 */
export type EvidenceScope = 'metadata' | 'snippet' | 'abstract' | 'fulltext';
/** One concrete free-full-text attempt, successful or not, shown in the UI. */
export interface ScholarFullTextAttempt {
    source: string;
    url?: string;
    ok: boolean;
    note: string;
    at: string;
}
/** Human-readable provenance of an acquired full text. */
export interface ScholarFullTextSource {
    provider: string;
    label: string;
    url?: string;
    license?: string;
    chars?: number;
    truncated?: boolean;
}
export type PaperAnalysisStatus = 'pending' | 'running' | 'retry' | 'done' | 'failed';
export type ScholarAlertPaperType = 'authored' | 'citing';
export type ScholarPublicationType = 'review' | 'research' | 'unknown';
export interface ScholarPaperCandidate {
    title: string;
    url: string;
    /** Optional DOI already known from the alert or a previous lookup. */
    doi?: string;
    /** Email-derived byline authors; metadata enrichment may later replace them. */
    authors?: string[];
    /** Explicitly flagged corresponding authors from public metadata. */
    correspondingAuthors?: string[];
    publicationType?: ScholarPublicationType;
    /** Manual imports remain untyped; alert emails must pass the strict classifier. */
    type?: ScholarAlertPaperType;
    matched_author?: string;
    cited_paper_title?: string;
    target_author?: string;
    /** Manual means an explicit user import, never a background mailbox trigger. */
    discoveredFrom?: 'scholar-alerts' | 'manual';
    /** Sanitized Scholar-alert body text; only used when no public abstract exists. */
    emailSnippet?: string;
}
export interface ScholarSource {
    provider: string;
    url: string;
    retrievedAt: string;
    fields: string[];
    note?: string;
}
export interface ScholarAnalysis {
    oneSentence: string;
    background: string;
    scientificQuestion: string;
    findings: string[];
    methodsAndEvidence: string[];
    innovations: string[];
    limitations: string[];
    relevance: string;
    experimentIdeas: string[];
    tags: string[];
    relevanceScore: number;
}
export interface ScholarPaper extends ScholarPaperCandidate {
    id: string;
    dedupeKey: string;
    doi?: string;
    authors: string[];
    correspondingAuthors: string[];
    publicationType: ScholarPublicationType;
    journal?: string;
    publishedAt?: string;
    abstract?: string;
    fullText?: string;
    evidenceScope: EvidenceScope;
    /** Which free-full-text route actually produced fullText. */
    fullTextSource?: ScholarFullTextSource;
    /** Every route that was tried, including failures, for honest evidence display. */
    fullTextAttempts: ScholarFullTextAttempt[];
    /** Local copy of a user-uploaded PDF; never leaves this machine. */
    localPdfPath?: string;
    sources: ScholarSource[];
    metadataErrors: string[];
    analysis?: ScholarAnalysis;
    analysisStatus: PaperAnalysisStatus;
    analysisSessionId?: string;
    lastError?: string;
    readAt?: string;
    favorite: boolean;
    dismissed?: boolean;
    dismissedAt?: string;
    note?: string;
    noteUpdatedAt?: string;
    createdAt: string;
    updatedAt: string;
}
export interface ScholarPreferences {
    enabled: boolean;
    account: string;
    folder: string;
    senders: string[];
    researchDirections: string;
    keywords: string;
    analysisPrompt: string;
    analysisLanguage: 'zh-CN' | 'en';
    modelProvider: string;
    modelId: string;
    relevanceRubric: string;
    reportDir: string;
    pollSeconds: number;
    maxPapersPerEmail: number;
    analysisTimeoutSeconds: number;
    maxAttempts: number;
    metadataContact: string;
    /** Optional user-supplied contact for compliant Unpaywall requests. */
    unpaywallEmail: string;
}
export interface ScholarEnvelope extends Pick<EmailArrivalEvent, 'eventId' | 'account' | 'folder' | 'uid' | 'uidValidity' | 'sender' | 'subject' | 'date' | 'hasAttachments'> {
}
export interface ScholarMessage {
    id: string;
    eventId: string;
    account: string;
    folder: string;
    uid: number | string;
    uidValidity: number;
    sender: string;
    subject: string;
    date?: string;
    status: 'pending' | 'processing' | 'done' | 'retry' | 'failed' | 'ignored';
    lastError?: string;
    paperIds: string[];
}
export interface ScholarJob {
    id: string;
    messageId?: string;
    paperId?: string;
    kind: 'message' | 'analysis';
    status: 'pending' | 'running' | 'retry' | 'done' | 'failed';
    attempt: number;
    maxAttempts: number;
    nextAttemptAt: number;
    leaseUntil: number;
    lastError?: string;
    sessionId?: string;
    createdAt: string;
    updatedAt: string;
}
export type ScholarMail = Pick<EmailReadResult, 'text' | 'rich' | 'from' | 'uidValidity' | 'truncated'> & Partial<Pick<EmailReadResult, 'subject' | 'date'>>;
export interface ScholarMailReader {
    read(account: string, uid: number | string, folder: string, signal?: AbortSignal, options?: {
        markRead?: boolean;
    }): Promise<ScholarMail>;
}
export interface ScholarMetadata extends ScholarPaperCandidate {
    doi?: string;
    authors: string[];
    correspondingAuthors: string[];
    publicationType: ScholarPublicationType;
    journal?: string;
    publishedAt?: string;
    abstract?: string;
    fullText?: string;
    evidenceScope: EvidenceScope;
    fullTextSource?: ScholarFullTextSource;
    fullTextAttempts?: ScholarFullTextAttempt[];
    pmid?: string;
    pmcid?: string;
    sources: ScholarSource[];
    metadataErrors: string[];
}
export interface ScholarMetadataProvider {
    enrich(candidate: ScholarPaperCandidate, signal?: AbortSignal): Promise<ScholarMetadata>;
}
export interface ScholarAnalysisInput {
    paper: ScholarPaper;
    preferences: ScholarPreferences;
    signal: AbortSignal;
    sessionId: string;
}
export interface ScholarAnalysisProvider {
    analyze(input: ScholarAnalysisInput): Promise<ScholarAnalysis>;
}
export declare function analysisIdentifiesReview(analysis: Pick<ScholarAnalysis, 'oneSentence' | 'background'>): boolean;
export declare function normalizePaperTitle(value: string): string;
export declare function normalizeDoi(value: unknown): string | undefined;
export declare function paperDedupeKey(candidate: ScholarPaperCandidate & {
    doi?: string;
}): string;
export declare function defaultScholarPreferences(host?: ScholarHostConfig): ScholarPreferences;
/** Whitelist editable preferences; unknown fields are rejected at the Host boundary. */
export declare function normalizeScholarPreferences(raw?: Partial<ScholarPreferences>, base?: ScholarPreferences): ScholarPreferences;
