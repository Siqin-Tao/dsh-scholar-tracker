import type { ScholarApplication } from './application.js';
export declare class ScholarWebBackend {
    private readonly application;
    constructor(application: ScholarApplication);
    private trusted;
    /**
     * Streaming PDF upload. The bytes travel only from the browser to this local
     * DSH Host route; parsing and storage stay on this machine and the file is
     * never forwarded to Supabase or any other service.
     */
    upload(request: Request): Promise<Response>;
    fetch(request: Request): Promise<Response>;
}
export declare function installScholarWeb(ctx: any, application: ScholarApplication): void;
