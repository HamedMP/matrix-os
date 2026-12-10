import { z } from "zod/v4";
import { callOp } from "./prefs-api";

/**
 * Import chats (3g.7) over the computer's setup import (`setupImport.*`, spec 2798 §9), called by name.
 * A scan only counts; nothing is imported until a previewed run is applied. Schemas read only what
 * the page shows and pass newer fields through.
 */
const ToolSchema = z.object({
  source: z.string().max(40),
  label: z.string().max(40),
  found: z.boolean(),
  counts: z.object({ sessions: z.number().int().nonnegative() }).passthrough(),
  paths: z.array(z.string().max(256)).max(4),
}).passthrough();
export type ScannedTool = z.infer<typeof ToolSchema>;

const TargetsSchema = z.object({ items: z.array(z.object({ computerId: z.string().max(128), computerName: z.string().max(64), toolsFound: z.number().int().nullable() }).passthrough()).max(64) });
const ScanSchema = z.object({ computerId: z.string().max(128), computerName: z.string().max(64), tools: z.array(ToolSchema).max(32), scannedAt: z.string().max(40) }).passthrough();
export type ScanView = z.infer<typeof ScanSchema>;

const RunSchema = z.object({
  id: z.string().max(128),
  status: z.enum(["preview", "running", "paused", "completed", "partial", "cancelled", "failed"]),
  items: z.array(z.object({ id: z.string().max(128), label: z.string().max(120), count: z.number().int().nonnegative(), conflict: z.boolean(), rejected: z.string().max(160).nullable() }).passthrough()).max(500),
  progress: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
  revision: z.number().int().nonnegative(),
}).passthrough();
export type RunView = z.infer<typeof RunSchema>;

export const importsApi = {
  targets: () => callOp("setupImport.targets", {}, TargetsSchema),
  scan: (computerId: string) => callOp("setupImport.scan", { computerId }, ScanSchema),
  create: (computerId: string, source: string) => callOp("setupImport.runs.create", { computerId, sources: [source] }, RunSchema),
  get: (runId: string) => callOp("setupImport.runs.get", { runId }, RunSchema),
  /** Applies a preview, keeping both copies on any name clash (never replaces what's in Matrix). */
  apply: (run: RunView) => callOp("setupImport.runs.apply", {
    runId: run.id,
    choices: Object.fromEntries(run.items.filter((item) => item.conflict).map((item) => [item.id, "keep_both"])),
    vaultHandoff: false,
    baseRevision: run.revision,
  }, RunSchema),
};

/** The two session sources Import chats lists, with where they live. */
export const SESSION_SOURCES = [
  { source: "codex", title: "Codex sessions", home: "~/.codex" },
  { source: "claude-code", title: "Claude Code sessions", home: "~/.claude" },
] as const;

export function sessionsCaption(tool: ScannedTool | undefined, home: string, scanned: boolean): string {
  if (!scanned) return `Looks in ${home}`;
  if (!tool || !tool.found) return `None found in ${home}`;
  const count = tool.counts.sessions;
  return `Found ${count.toLocaleString("en-US")} session${count === 1 ? "" : "s"} in ${tool.paths[0] ?? home}`;
}

export function runCaption(run: RunView): string {
  if (run.status === "completed") return `Imported ${run.progress.total.toLocaleString("en-US")}`;
  if (run.status === "failed" || run.status === "cancelled") return "Import stopped. Try again.";
  if (run.status === "paused") return "Paused at a checkpoint";
  const total = Math.max(1, run.progress.total);
  return `Importing ${Math.round((run.progress.done / total) * 100)}% · ${run.progress.done.toLocaleString("en-US")} / ${run.progress.total.toLocaleString("en-US")}`;
}
