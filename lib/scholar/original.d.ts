export interface ScholarOriginalWebSource {
    title: string;
    url: string;
    snippet: string;
    publishedAt: string;
    content: string;
}
/**
 * Search public web sources through DSH, not a Scholar account or browser scraper.
 * Result snippets and fetched text are untrusted inputs for a text-only model.
 */
export declare function searchOriginalWeb(ctx: any, rawTitle: string, signal?: AbortSignal): Promise<{
    sources: ScholarOriginalWebSource[];
    warnings: string[];
}>;
