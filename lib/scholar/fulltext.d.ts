import type { ScholarFullTextAttempt, ScholarFullTextSource } from './types.js';
/** JATS (Europe PMC / bioRxiv / PubMed Central) → labelled, section-priority text. */
export declare function jatsToSections(xml: string, cap?: number): string | undefined;
export interface FullTextRequest {
    title: string;
    url?: string;
    doi?: string;
    pmid?: string;
    pmcid?: string;
    emailSnippet?: string;
}
export interface FullTextResolution {
    text?: string;
    source?: ScholarFullTextSource;
    attempts: ScholarFullTextAttempt[];
}
export interface ScholarFullTextOptions {
    fetch?: typeof fetch;
    download?: (url: string, cap: number, signal?: AbortSignal, options?: {
        maxRedirects?: number;
        timeoutMs?: number;
    }) => Promise<Buffer>;
    contact?: string;
    unpaywallEmail?: string;
    now?: () => string;
    cap?: number;
    timeoutMs?: number;
}
/**
 * Legal, free full-text waterfall. Every layer stops the chain on success and
 * every failure is recorded so the card can explain exactly what was tried.
 */
export declare class ScholarFullTextClient {
    private readonly requestFetch;
    private readonly download;
    private readonly contact;
    private readonly unpaywallEmail;
    private readonly now;
    private readonly cap;
    private readonly timeoutMs;
    private readonly attempts;
    constructor(options?: ScholarFullTextOptions);
    private record;
    private json;
    private string;
    private success;
    /** 1. Europe PMC FullText XML, only for records that are explicitly open. */
    private europePmc;
    private recordFailure;
    private acquirePdf;
    private tryUrl;
    /** 2. OpenAlex best/locations; widest legal OA coverage. */
    private openAlex;
    /** 2b. Unpaywall needs the user's own email; skipped rather than spoofed. */
    private unpaywall;
    /** 3. arXiv / bioRxiv / medRxiv / ChemRxiv direct routes. */
    private preprint;
    /** 3b. Semantic Scholar's openAccessPdf as the final API fallback. */
    private semanticScholar;
    /** 3c. Last resort: the publisher/DOI landing page's citation_pdf_url. */
    private landing;
    resolve(request: FullTextRequest, signal?: AbortSignal): Promise<FullTextResolution>;
}
