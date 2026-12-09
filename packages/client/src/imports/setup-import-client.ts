import type {
  ApplyImportRequest, ImportRun, ImportRunControlRequest, ImportSource, ScanResult, ScanTarget, WelcomeReport,
} from "@matrix-os/contracts/setup-import";
import type { CallOptions } from "../transport.js";

/**
 * `client.setupImport.*` (gateway on the owner's Main computer; spec 2798 §9), bound to `/api/setup-import/*`.
 * Nothing is imported until the owner confirms a previewed run with `apply`.
 */
export interface SetupImportClient {
  /** Computers the owner can scan, with what each last scan found. */
  targets(options?: CallOptions): Promise<ScanTarget[]>;
  scan(input: { computerId: string }, options?: CallOptions): Promise<ScanResult>;
  runs: {
    create(input: { computerId: string; sources: ImportSource[] }, options?: CallOptions): Promise<ImportRun>;
    get(input: { runId: string }, options?: CallOptions): Promise<ImportRun>;
    apply(input: ApplyImportRequest, options?: CallOptions): Promise<ImportRun>;
    undoItem(input: { runId: string; itemId: string }, options?: CallOptions): Promise<ImportRun>;
    control(input: ImportRunControlRequest, options?: CallOptions): Promise<ImportRun>;
    welcomeReport(input: { runId: string }, options?: CallOptions): Promise<WelcomeReport>;
  };
}
