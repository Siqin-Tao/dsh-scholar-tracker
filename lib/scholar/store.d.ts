import { type ScholarAnalysis, type ScholarEnvelope, type ScholarFullTextAttempt, type ScholarFullTextSource, type ScholarJob, type ScholarMessage, type ScholarMetadata, type ScholarPaper, type ScholarPaperCandidate, type ScholarPreferences } from './types.js';
export interface ScholarPaperQuery {
    search?: string;
    favorite?: boolean;
    unread?: boolean;
    status?: string;
    sort?: 'author' | 'updated' | 'dismissed';
    /** false/default returns visible library papers; true returns only the recycle bin. */
    dismissed?: boolean;
    /** Only verified authored/citing records; all other records are hidden. */
    eligibleOnly?: boolean;
    limit?: number;
    offset?: number;
}
export interface ScholarStoreSnapshot {
    papers: number;
    unread: number;
    favorites: number;
    jobs: Record<string, number>;
    lastError?: string;
}
/** One profile-owned SQLite store. All multi-row transitions run in transactions. */
export declare class ScholarStore {
    readonly root: string;
    readonly file: string;
    private readonly db;
    private closed;
    constructor(root: string, initialPreferences: ScholarPreferences);
    close(): void;
    private transaction;
    getPreferences(): ScholarPreferences;
    savePreferences(patch: Partial<ScholarPreferences>): ScholarPreferences;
    /** Pure local work only: safe to call inside the upstream 10-second envelope callback. */
    ingestEnvelope(event: ScholarEnvelope, preferences: ScholarPreferences): {
        id: string;
        inserted: boolean;
    };
    claimJob(now?: number, leaseMs?: number): ScholarJob | undefined;
    private syncFailedPaperStatuses;
    getJob(id: string): ScholarJob;
    completeMessage(messageId: string, count: number, ignoreReason?: string): void;
    upsertCandidates(messageId: string | undefined, candidates: ScholarPaperCandidate[], maxAttempts: number): ScholarPaper[];
    updateMetadata(paperId: string, metadata: ScholarMetadata): void;
    /** Attach a locally parsed PDF (or any user-supplied full text) and mark it as full evidence. */
    applyFullText(paperId: string, input: {
        fullText: string;
        source: ScholarFullTextSource;
        attempts: ScholarFullTextAttempt[];
        localPdfPath?: string;
    }): void;
    getLocalPdfPath(paperId: string): string | undefined;
    /**
     * An upload may land while the analysis job is already running. Mark the paper
     * so completeAnalysis re-queues it instead of silently analysing stale text.
     */
    requestReanalysisAfterRun(paperId: string): boolean;
    attachSession(jobId: string, sessionId: string): void;
    completeAnalysis(paperId: string, analysis: ScholarAnalysis, sessionId?: string, publicationType?: 'review'): void;
    failJob(jobId: string, reason: unknown, now?: number): {
        retryAt?: number;
    };
    reanalyze(paperId: string, preferences: ScholarPreferences): {
        queued: boolean;
        status: ScholarJob['status'];
    };
    setRead(paperId: string, read: boolean): void;
    setFavorite(paperId: string, favorite: boolean): void;
    dismissPaper(paperId: string): ScholarPaper;
    restorePaper(paperId: string): ScholarPaper;
    savePaperNote(paperId: string, value: string): ScholarPaper;
    private rememberDeletion;
    deletePaperPermanently(paperId: string): {
        deleted: true;
        dedupeKey: string;
    };
    clearTrash(): {
        deleted: number;
    };
    hasTombstone(dedupeKey: string): boolean;
    setCorrespondingAuthors(paperId: string, authors: string[]): void;
    findPaper(candidate: ScholarPaperCandidate & {
        doi?: string;
    }): ScholarPaper | undefined;
    getPaper(id: string): ScholarPaper | undefined;
    private paper;
    listPapers(query?: ScholarPaperQuery): {
        items: ScholarPaper[];
        total: number;
    };
    getMessage(id: string): ScholarMessage | undefined;
    recentMessages(limit?: number): ScholarMessage[];
    recentJobs(limit?: number): ScholarJob[];
    snapshot(): ScholarStoreSnapshot;
}
