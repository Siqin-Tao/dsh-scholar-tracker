/**
 * Small, dependency-free normalizers shared by the Scholar email parser and every
 * external metadata/full-text query. They only rewrite text and URLs; they never
 * fetch, execute or interpret anything.
 */
/** Google Scholar alerts prefix titles with "[HTML]", "[PDF]", "[BOOK]" or "[CITATION]". */
export declare function cleanScholarTitle(value: unknown): string;
/** Scholar wraps every result link in a redirect; the payload holds the real target. */
export declare function decodeScholarTarget(value: unknown): {
    url?: string;
    doi?: string;
    redirect: boolean;
};
export declare function doiOf(value: unknown): string | undefined;
/**
 * Keep the evidence that Scholar actually put in the alert body. This is not an
 * abstract and is labelled as an email snippet everywhere downstream.
 */
export declare function emailSnippetOf(lines: string[] | undefined, cap?: number): string | undefined;
/** Normalize a DOI-bearing URL or bare DOI into the canonical DOI form. */
export declare function scholarDoi(...values: unknown[]): string | undefined;
