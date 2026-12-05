import type { EmailRichBody } from '../types.js';
import { type ScholarAlertPaperType, type ScholarAnalysis, type ScholarPublicationType, type ScholarSource } from './types.js';
export type TrackerNow = Date | string | number | undefined;
/** Renderer contract record; field names are part of the HTML payload schema. */
export interface TrackerPaperRecord {
    id: string;
    dedupe_key: string;
    title: string;
    url: string;
    doi?: string;
    authors: string[];
    correspondingAuthors: string[];
    publicationType: ScholarPublicationType;
    journal?: string;
    published_at?: string;
    evidence_scope: 'metadata' | 'abstract' | 'fulltext';
    analysis_status: 'pending' | 'running' | 'retry' | 'done' | 'failed';
    analysis_session_id?: string;
    last_error?: string;
    type?: ScholarAlertPaperType;
    matched_author?: string;
    cited_paper_title?: string;
    target_author?: string;
    analysis?: ScholarAnalysis;
    warnings: string[];
    sources: ScholarSource[];
    first_seen_at: string;
    last_seen_at: string;
    message_ids: string[];
    is_new?: boolean;
}
export interface TrackerMailInput {
    uid: number | string;
    subject?: string;
    date?: string;
    from?: string;
    text: string;
    rich?: EmailRichBody;
    /** Optional stable Gmail/message id; defaults to `${account || 'default'}:${uid}`. */
    message_id?: string;
    account?: string;
}
export interface TrackerFilteredMail {
    uid: number | string;
    subject: string;
    reason: string;
}
export interface TrackerSyncResult {
    processed: number;
    skipped: number;
    filtered: TrackerFilteredMail[];
    newPapers: TrackerPaperRecord[];
    newCitations: number;
    newAuthors: string[];
    discardedPapers: number;
}
export interface TrackerSyncState {
    version: 1;
    last_sync_at: string | null;
    processed_message_ids: string[];
    new_paper_ids_last_sync: string[];
    new_authors_last_sync: string[];
    stats: {
        mode?: string;
        processed_messages?: number;
        skipped_messages?: number;
        filtered_messages?: number;
        discarded_papers?: number;
        new_citations?: number;
        papers_total?: number;
        messages_total?: number;
    };
}
export interface ScholarTrackerOptions {
    followedPath?: string;
    ignoredPath?: string;
}
export interface TrackerAutoRefresh {
    enabled?: boolean;
    interval_seconds?: number;
}
export declare class ScholarTracker {
    readonly rootDir: string;
    readonly followedPath: string;
    readonly ignoredPath: string;
    readonly papersDbPath: string;
    readonly syncStatePath: string;
    private papers?;
    private byKey?;
    private state?;
    private processed?;
    constructor(rootDir: string, options?: ScholarTrackerOptions);
    private ensureLoaded;
    private followedBook;
    private findByCandidate;
    private register;
    private newRecordId;
    private rememberMessageId;
    private persist;
    /** Ingest Scholar alert emails incrementally, discovering new followed authors first. */
    ingestEmails(messages: TrackerMailInput[], options?: {
        now?: TrackerNow;
        limit?: number;
    }): TrackerSyncResult;
    /**
     * Import the existing plugin SQLite store READ-ONLY. Messages are merged by
     * their envelope event_id, so re-importing the same database is an incremental
     * no-op. Pending/processing messages are left for a later import. Analysis and
     * metadata JSON columns are preserved as parsed values. No writes to SQLite.
     */
    importFromPluginStore(sqlitePath: string, options?: {
        now?: TrackerNow;
    }): TrackerSyncResult;
    /** A paper is new on the report for 24h after first sight, or if it arrived in the last sync. */
    isNewOnReport(record: Pick<TrackerPaperRecord, 'id' | 'first_seen_at'>, now?: TrackerNow): boolean;
    reportPayload(options?: {
        now?: TrackerNow;
        autoRefresh?: TrackerAutoRefresh;
    }): {
        records: TrackerPaperRecord[];
        meta: Record<string, unknown>;
    };
    /** Debug view used by the CLI --print-state flag. */
    debugState(): Record<string, unknown>;
}
