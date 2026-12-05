export interface PdfExtraction {
    pages: string[];
    totalPages: number;
    method: 'pdfjs' | 'pdftotext' | 'pymupdf';
}
/** pdfjs (bundled, no system dependency) with honest pdftotext/PyMuPDF fallbacks. */
export declare function extractPdfText(bytes: Uint8Array, signal?: AbortSignal): Promise<PdfExtraction>;
/** Remove repeated page chrome and page numbers before any model-facing truncation. */
export declare function cleanPdfPages(pages: string[]): string[];
/** Drop the trailing reference list; it is long, citation-heavy and low evidence. */
export declare function stripReferenceList(text: string): string;
/**
 * Budget-aware excerpt: Abstract → Results → Methods → Discussion → Introduction.
 * The returned marker tells the analysis prompt that the tail was cut, never a
 * claim that the whole paper is present.
 */
export declare function structuredExcerpt(text: string, cap?: number): {
    text: string;
    truncated: boolean;
    chars: number;
};
export interface FullTextDocument {
    text: string;
    chars: number;
    truncated: boolean;
}
/** PDF bytes → cleaned, references-free, priority-truncated full text. */
export declare function pdfToFullText(bytes: Uint8Array, options?: {
    cap?: number;
    signal?: AbortSignal;
}): Promise<FullTextDocument & {
    pages: number;
    method: string;
}>;
