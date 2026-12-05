import type { EmailRichBody } from '../types.js';
import { type FollowedAuthorBook, type ScholarSubjectDecision } from './filter.js';
import { type ScholarPaperCandidate } from './types.js';
export type ScholarEntryRejection = 'no-followed-author-or-verified-citation' | 'invalid-citation' | 'citation-target-unverified' | 'over-limit';
export interface ScholarDiscardedPaper {
    title: string;
    url: string;
    reason: ScholarEntryRejection;
    byline?: string;
    cited_paper_title?: string;
}
export interface ScholarAlertParseResult {
    subject: ScholarSubjectDecision;
    papers: ScholarPaperCandidate[];
    discarded: ScholarDiscardedPaper[];
    rawCount: number;
}
/**
 * Generic title/link extraction, retained for explicit manual imports.
 * Automatic Scholar alert processing MUST use parseScholarAlert below.
 */
export declare function extractScholarPapers(mail: {
    text: string;
    rich?: EmailRichBody;
}, limit?: number): ScholarPaperCandidate[];
/** Pure, strict Scholar filter shared by production ingestion and dry-run. */
export declare function parseScholarAlert(mail: {
    text: string;
    rich?: EmailRichBody;
    subject?: string;
}, followedAuthors: FollowedAuthorBook, limit?: number): ScholarAlertParseResult;
