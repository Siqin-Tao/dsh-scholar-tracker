import { type FullTextRequest, type FullTextResolution } from './fulltext.js';
import type { EmailRuntime } from '../runtime.js';
import type { ScholarStore, ScholarPaperQuery } from './store.js';
import { type ScholarAnalysisProvider, type ScholarEnvelope, type ScholarHostConfig, type ScholarMetadataProvider } from './types.js';
export interface ScholarFullTextProvider {
    resolve(request: FullTextRequest, signal?: AbortSignal): Promise<FullTextResolution>;
}
interface EmailTasksAdapter {
    subscribe(id: string, handler: (event: ScholarEnvelope) => unknown): () => void;
    status(): unknown;
}
export declare class ScholarApplication {
    private readonly store;
    private readonly runtime;
    private readonly emailTasks;
    private readonly host;
    private readonly ctx;
    private readonly metadata;
    private readonly agent;
    private readonly metadataFactory?;
    private readonly fullTextFactory?;
    private unsubscribe?;
    private timer?;
    private running?;
    private manualRun;
    private stopped;
    private abort;
    private lastWorkerError?;
    /** Authors auto-added from a strong Scholar alert feature, newest first. */
    private recentDiscoveries;
    constructor(store: ScholarStore, runtime: EmailRuntime, emailTasks: EmailTasksAdapter, host: ScholarHostConfig, ctx: any, metadata: ScholarMetadataProvider, agent: ScholarAnalysisProvider, metadataFactory?: (() => ScholarMetadataProvider) | undefined, fullTextFactory?: (() => ScholarFullTextProvider) | undefined);
    static create(options: {
        store: ScholarStore;
        runtime: EmailRuntime;
        emailTasks: EmailTasksAdapter;
        host: ScholarHostConfig;
        ctx: any;
        metadata?: ScholarMetadataProvider;
        agent?: ScholarAnalysisProvider;
        fullText?: ScholarFullTextProvider;
    }): ScholarApplication;
    start(): void;
    stop(): Promise<void>;
    ingest(event: ScholarEnvelope): {
        id: string;
        inserted: boolean;
    };
    wake(manual?: boolean): Promise<void>;
    private processMessage;
    private processPaper;
    /**
     * Agent/CLI entry for the same local-upload path. It is deliberately separate
     * from the HTTP action switch so a same-origin web request can never ask the
     * Host to read an arbitrary absolute path.
     */
    attachUploadedPdfFromPath(paperId: string, filePath: string): Promise<Record<string, unknown>>;
    /**
     * Parse a user-supplied PDF entirely on this machine, store it under the
     * profile data directory, and queue one new analysis over the extracted text.
     * Nothing is sent to Supabase or any storage service.
     */
    attachUploadedPdf(paperId: string, bytes: Uint8Array, filename: string): Promise<Record<string, unknown>>;
    /** Explicit user-selected history backfill; never an automatic old-mail scan. */
    backfill(body: Record<string, unknown>): Promise<{
        items: unknown[];
    }>;
    reportDirectory(): string;
    exportMarkdown(paperId: string): {
        path: string;
        filename: string;
    };
    private followedAuthorsFilePath;
    private ignoredAuthorsFilePath;
    private followedAuthorBook;
    /** A missing ignore list is an empty list; a malformed one fails closed. */
    private ignoredAuthorBook;
    /** Subject-only pre-check: keyword alerts can never be promoted to authors. */
    private isDiscoverableAlert;
    /** Append atomically, then reload so the same run parses with the new author. */
    private autoFollowAuthor;
    private followedAuthorsInfo;
    snapshot(query?: ScholarPaperQuery): Promise<Record<string, unknown>>;
    action(body: Record<string, unknown>): Promise<unknown>;
}
export {};
