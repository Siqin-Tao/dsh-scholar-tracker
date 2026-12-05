import type { EmailConfig } from '../config.js';
import { ScholarApplication } from './application.js';
import { type ScholarHostConfig, type ScholarPreferences } from './types.js';
export interface ScholarConsumerBridge {
    config: EmailConfig;
    setPreferences(getter: () => ScholarPreferences): void;
}
/** Keep mutable author books in the active profile, seeding once from legacy package files. */
export declare function configureScholarStorage(root: string, host: ScholarHostConfig): ScholarHostConfig;
/** Add one namespaced Scholar consumer without changing user-owned consumers. */
export declare function scholarConsumerBridge(config: EmailConfig, host: ScholarHostConfig): ScholarConsumerBridge;
/** Same-package integration: it shares both EmailRuntime and the real MailConsumerBackend. */
export declare function installScholarApplication(ctx: any, runtime: Parameters<typeof ScholarApplication.create>[0]['runtime'], emailTasks: Parameters<typeof ScholarApplication.create>[0]['emailTasks'], host: ScholarHostConfig, bridge: ScholarConsumerBridge, onReady?: (application: ScholarApplication) => void): void;
export * from './types.js';
export { ScholarStore } from './store.js';
export { ScholarApplication } from './application.js';
export { ScholarMetadataClient } from './metadata.js';
export { DshScholarAgent, parseScholarAnalysis, buildScholarAnalysisPrompt, assertScholarEvidenceClaims } from './agent.js';
export { ScholarFullTextClient, jatsToSections } from './fulltext.js';
export { extractPdfText, pdfToFullText, cleanPdfPages, stripReferenceList, structuredExcerpt } from './pdf-text.js';
export { cleanScholarTitle, decodeScholarTarget, doiOf as scholarDoiFromText, emailSnippetOf } from './clean.js';
export { extractScholarPapers, parseScholarAlert } from './email.js';
export { classifyScholarAlertSubject, loadFollowedAuthors, parseFollowedAuthors, parseIgnoredAuthors, matchFollowedAuthorByline, matchFollowedAuthorName, scholarAuthorsFromByline, defaultFollowedAuthorsPath, serializeFollowedAuthors, } from './filter.js';
export type { FollowedAuthor, FollowedAuthorBook } from './filter.js';
export { appendFollowedAuthor, appendIgnoredAuthor, defaultIgnoredAuthorsPath, discoverScholarAuthor, generateAuthorAliases, isIgnoredAuthor, isPlausiblePersonName, loadIgnoredAuthors, } from './discovery.js';
export type { AppendAuthorEntry, ScholarAuthorDiscovery } from './discovery.js';
export { ScholarTracker } from './tracker.js';
export type { ScholarTrackerOptions, TrackerAutoRefresh, TrackerFilteredMail, TrackerMailInput, TrackerPaperRecord, TrackerSyncResult, TrackerSyncState, } from './tracker.js';
export { searchOriginalWeb } from './original.js';
