import type { ScholarMetadata, ScholarMetadataProvider, ScholarPaperCandidate } from './types.js';
export declare function arxivIdOf(value: unknown): string | undefined;
export declare function biorxivServerOf(value: unknown): 'biorxiv' | 'medrxiv' | undefined;
export interface ScholarMetadataOptions {
    fetch?: typeof fetch;
    contact?: string;
    userAgent?: string;
    timeoutMs?: number;
    now?: () => string;
}
export declare class ScholarMetadataClient implements ScholarMetadataProvider {
    private readonly requestFetch;
    private readonly contact;
    private readonly userAgent;
    private readonly timeoutMs;
    private readonly now;
    constructor(options?: ScholarMetadataOptions);
    private once;
    /** Retry transient failures (timeouts, network resets, 429/5xx) but never the caller's abort. */
    private request;
    private crossref;
    private openAlex;
    private europePmc;
    private semanticScholar;
    private pubmed;
    private arxiv;
    private biorxiv;
    private chemrxiv;
    private preprint;
    enrich(candidate: ScholarPaperCandidate, signal?: AbortSignal): Promise<ScholarMetadata>;
}
