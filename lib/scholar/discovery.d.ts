import type { EmailRichBody } from '../types.js';
import { type FollowedAuthorBook, type ScholarAlertKind } from './filter.js';
export interface ScholarAuthorDiscovery {
    name: string;
    kind: ScholarAlertKind;
    /** Bounded human-readable evidence (subject line or footer anchor text). */
    evidence: string;
}
export interface AppendAuthorEntry {
    name: string;
    aliases?: string[];
    added_at?: string;
    source?: 'manual' | 'auto_discovered';
}
/** lib/scholar/discovery.js -> package-root/ignored_authors.json (next to followed_authors.json). */
export declare function defaultIgnoredAuthorsPath(): string;
/** Tolerant of a missing file only; malformed content fails closed like the followed list. */
export declare function loadIgnoredAuthors(path?: string): FollowedAuthorBook;
export declare function isIgnoredAuthor(name: string, ignoredBook: FollowedAuthorBook): boolean;
/**
 * Common English Scholar byline abbreviations: dotted initials, bare initials,
 * and a joined-initials variant for multi-given-name authors. Particles attach
 * to the family name. Never returns the exact input; capped at 8 aliases.
 */
export declare function generateAuthorAliases(name: string): string[];
/** Conservative person-name heuristic; keyword/topic targets must never become authors. */
export declare function isPlausiblePersonName(value: string): boolean;
/**
 * Discover a NEW followed author from strong, author-specific Scholar evidence
 * only: an exact alert subject target or an author-specific unfollow footer.
 * Recommended/related alerts, ignored names, keyword targets and already
 * followed authors always return undefined.
 */
export declare function discoverScholarAuthor(mail: {
    subject?: string;
    text: string;
    rich?: EmailRichBody;
    from?: string;
}, book: FollowedAuthorBook, ignored?: FollowedAuthorBook): ScholarAuthorDiscovery | undefined;
/**
 * Atomically append one author (tmp file + rename, mode 0600). Re-reads and
 * revalidates the file first; refuses duplicates, ignored names, ambiguous
 * alias collisions and books over the 100-author cap. Returns the updated book.
 */
export declare function appendFollowedAuthor(path: string, entry: AppendAuthorEntry, options?: {
    ignored?: FollowedAuthorBook;
}): FollowedAuthorBook;
/** Same atomic append pattern for ignored_authors.json (default source: manual). */
export declare function appendIgnoredAuthor(path: string, entry: AppendAuthorEntry): FollowedAuthorBook;
