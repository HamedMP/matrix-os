import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import {
  ApplyImportRequestSchema, CreateImportRunRequestSchema, ImportRunControlRequestSchema, ImportRunSchema, ScanRequestSchema, ScanResultSchema,
  ScanTargetSchema, UndoImportItemRequestSchema, WelcomeReportSchema,
} from "@matrix-os/contracts/setup-import";

/**
 * Bring your setup (spec 2798 §4, Figma 87.5-87.8) as App OS operations, served by the owner's gateway
 * (`packages/gateway/src/setup-import/operations.ts`) behind `studio_v2_setup_import`. Scans read counts
 * only. Applying a previewed run copies files into Matrix, so it is human-only: nothing is imported without
 * the owner pressing Import.
 */
const RunId = z.string().uuid();

export const SCOPES = {
  "setupImport.read": { tier: "ordinary", title: "See which agent tools Matrix found and your imports", warning: "" },
  "setupImport.write": {
    tier: "risky", title: "Scan your computers for agent tools and plan imports",
    warning: "This will be able to look for agent tools in your home folder and count what they hold.",
  },
  "setupImport.apply": {
    tier: "risky", title: "Import or undo agent tools, history and skills",
    warning: "Only you can import; Matrix never lets an app, view or token copy your history.", humanOnly: true,
  },
} as const satisfies Record<string, AppOsScopeDefinition>;

export const OPERATIONS = {
  "setupImport.targets": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.read",
    input: z.strictObject({}), output: z.strictObject({ items: z.array(ScanTargetSchema).max(64) }),
  },
  "setupImport.scan": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.write", input: ScanRequestSchema, output: ScanResultSchema },
  "setupImport.runs.create": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.write", input: CreateImportRunRequestSchema, output: ImportRunSchema },
  "setupImport.runs.get": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.read", input: z.strictObject({ runId: RunId }), output: ImportRunSchema },
  "setupImport.runs.apply": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.apply", input: ApplyImportRequestSchema, output: ImportRunSchema },
  "setupImport.runs.undoItem": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.apply", input: UndoImportItemRequestSchema, output: ImportRunSchema },
  "setupImport.runs.control": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.apply", input: ImportRunControlRequestSchema, output: ImportRunSchema },
  "setupImport.runs.welcomeReport": { since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "setupImport.read", input: z.strictObject({ runId: RunId }), output: WelcomeReportSchema },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const read = ["app", "view", "token"] as const;
export const BINDINGS = {
  "setupImport.targets": { title: "List computers with tools to bring over", stability: "beta", grantableTo: read, http: true },
  "setupImport.scan": { title: "Scan a computer for agent tools", stability: "beta", grantableTo: ["token"], http: true },
  "setupImport.runs.create": { title: "Plan an import run", stability: "beta", grantableTo: ["token"], http: true },
  "setupImport.runs.get": { title: "Show an import run", stability: "beta", grantableTo: read, http: true },
  "setupImport.runs.apply": { title: "Import a planned setup", stability: "beta", grantableTo: [], http: true },
  "setupImport.runs.undoItem": { title: "Undo one imported item", stability: "beta", grantableTo: [], http: true },
  "setupImport.runs.control": { title: "Pause, resume or cancel an import run", stability: "beta", grantableTo: [], http: true },
  "setupImport.runs.welcomeReport": { title: "Show the Welcome Report for an import run", stability: "beta", grantableTo: read, http: true },
} as const satisfies Record<string, PublicApiBinding>;
