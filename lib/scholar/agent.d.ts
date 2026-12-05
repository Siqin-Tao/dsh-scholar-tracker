import type { ScholarAnalysis, ScholarAnalysisInput, ScholarAnalysisProvider } from './types.js';
export declare const SCHOLAR_SESSION_PREFIX = "dsh-scholar-analysis-";
/**
 * Hard anti-hallucination guard: an analysis that only saw an abstract, an email
 * snippet or a title may not claim to have read the paper. Disclaimers are
 * masked first so the required "未阅读全文" honesty phrase is not rejected.
 */
export declare function assertScholarEvidenceClaims(analysis: ScholarAnalysis, scope: string): void;
/** Parse structured research output; prose outside a code fence is never treated as commands. */
export declare function parseScholarAnalysis(raw: string): ScholarAnalysis;
/** Refuse every tool in the dedicated analysis scope, regardless of untrusted prompt content. */
export declare function installScholarAgentIsolation(ctx: any, sessionPrefix?: string): void;
export declare function buildScholarAnalysisPrompt(input: ScholarAnalysisInput): string;
/** DSH-native, one-Session-per-paper analysis with a real Session-local model selection. */
export declare class DshScholarAgent implements ScholarAnalysisProvider {
    private readonly ctx;
    private readonly cwd;
    constructor(ctx: any, cwd: () => string);
    analyze(input: ScholarAnalysisInput): Promise<ScholarAnalysis>;
}
