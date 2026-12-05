export interface FollowedAuthor {
    /** Canonical name used in citation-graph output. */
    name: string;
    /** Scholar byline variants, including initials with or without periods. */
    aliases: string[];
    /** Optional ISO timestamp recorded when the entry was appended. Legacy files omit it. */
    added_at?: string;
    /** Optional provenance: 'manual' or 'auto_discovered'. Legacy files omit it. */
    source?: string;
}
export interface ResolvedFollowedAuthor extends FollowedAuthor {
    signatures: string[];
}
export interface FollowedAuthorBook {
    authors: ResolvedFollowedAuthor[];
}
export interface FollowedAuthorMatch {
    name: string;
    matchedName: string;
    byline: string;
}
export type ScholarAlertKind = 'new-articles' | 'new-citations';
export type ScholarSubjectRejection = 'empty-subject' | 'recommended-or-related' | 'unsupported-subject' | 'missing-target-author' | 'keyword-or-unfollowed-target';
export type ScholarSubjectDecision = {
    accepted: true;
    kind: ScholarAlertKind;
    targetAuthor: string;
    subjectTarget: string;
} | {
    accepted: false;
    reason: ScholarSubjectRejection;
    kind?: ScholarAlertKind;
    subjectTarget?: string;
};
/** lib/scholar/filter.js -> package-root/followed_authors.json. */
export declare function defaultFollowedAuthorsPath(): string;
export declare function normalizeAuthorName(value: string): string;
export declare function parseFollowedAuthors(value: unknown): FollowedAuthorBook;
/** Same strict validation, but an empty ignore list is a valid initial state. */
export declare function parseIgnoredAuthors(value: unknown): FollowedAuthorBook;
/** Canonical config JSON: name/aliases/added_at/source only; signatures are derived on load. */
export declare function serializeFollowedAuthors(book: FollowedAuthorBook): {
    authors: FollowedAuthor[];
};
export declare function loadFollowedAuthors(path?: string): FollowedAuthorBook;
export declare function matchFollowedAuthorName(value: string, book: FollowedAuthorBook): ResolvedFollowedAuthor | undefined;
/** Split only Scholar's byline, never the abstract or complete email body. */
export declare function scholarAuthorsFromByline(byline: string): string[];
export declare function matchFollowedAuthorByline(byline: string, book: FollowedAuthorBook): FollowedAuthorMatch | undefined;
/** Subject-level hard filter. No body parsing happens when this rejects. */
export declare function classifyScholarAlertSubject(rawSubject: string, book: FollowedAuthorBook): ScholarSubjectDecision;
