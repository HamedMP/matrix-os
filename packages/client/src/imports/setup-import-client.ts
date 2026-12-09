import type { ApplyImportRequest, ImportRun, ImportSource, ScanResult, WelcomeReport } from "@matrix-os/contracts/setup-import";
import type { CallOptions } from "../transport.js";

/**
 * `client.setupImport.*` (gateway on the scanned computer; spec 2798 §9). The skeleton ships an
 * in-memory fixture (`@matrix-os/ui/setup-import`); the backend layer binds these to `/api/setup-import/*`.
 */
export interface SetupImportClient {
  scan(input: { computerId: string }, options?: CallOptions): Promise<ScanResult>;
  runs: {
    create(input: { computerId: string; sources: ImportSource[] }, options?: CallOptions): Promise<ImportRun>;
    get(input: { runId: string }, options?: CallOptions): Promise<ImportRun>;
    apply(input: ApplyImportRequest, options?: CallOptions): Promise<ImportRun>;
    undoItem(input: { runId: string; itemId: string }, options?: CallOptions): Promise<ImportRun>;
    welcomeReport(input: { runId: string }, options?: CallOptions): Promise<WelcomeReport>;
  };
}
