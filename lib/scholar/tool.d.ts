import type { ScholarApplication } from './application.js';
/** UI and Agent callers deliberately share ScholarApplication.action (no second business path). */
export declare function buildScholarPaperTool(getApplication: () => ScholarApplication | undefined): any;
