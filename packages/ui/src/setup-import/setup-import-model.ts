import type { ConflictChoice, DetectedTool, ImportRun, ImportRunItem, ImportSource, PreviewItem, ScanResult, WelcomeReport } from "@matrix-os/contracts/setup-import";
import type { AgentLogoKind } from "../agent-logo-kind.js";
import type { PillTone } from "../studio/primitives/primitive-model.js";

/** Pure view-model for section 87.5-87.9, shared by Web Desktop, Web Canvas and Electron Desktop. */

const number = (value: number) => value.toLocaleString("en-US");

export const SOURCE_LABEL: Record<ImportSource, string> = {
  herdr: "Herdr", t3code: "t3code", "claude-code": "Claude Code", codex: "Codex CLI", orca: "Orca", conductor: "Conductor", cursor: "Cursor",
  opencode: "OpenCode", pi: "Pi", openclaw: "OpenClaw", antigravity: "Antigravity (agy)", generic: "Generic / any agent",
};

/** Shipped logo for a source, when one exists; others get a letter tile. */
export const SOURCE_LOGO: Partial<Record<ImportSource, AgentLogoKind>> = { "claude-code": "claude", codex: "codex", opencode: "opencode", pi: "pi", openclaw: "openclaw" };

/** Tools picked for import by default: everything found. */
export function defaultSelection(scan: ScanResult): ImportSource[] {
  return scan.tools.filter((tool) => tool.found).map((tool) => tool.source);
}

/** "7 tools · 2,192 sessions (6 live) · 28 skills · 6 MCPs" over the picked tools. */
export function scanTotals(tools: readonly DetectedTool[], picked: ReadonlySet<ImportSource>): string {
  const chosen = tools.filter((tool) => tool.found && picked.has(tool.source));
  const sum = (key: keyof DetectedTool["counts"]) => chosen.reduce((total, tool) => total + tool.counts[key], 0);
  const live = sum("livePanes");
  return `${chosen.length} ${chosen.length === 1 ? "tool" : "tools"} · ${number(sum("sessions"))} sessions${live > 0 ? ` (${live} live)` : ""} · ${sum("skills")} skills · ${sum("mcps")} MCPs`;
}

/** "Found Claude Code (312) and 2 live panes." for the pairing screen; null when nothing is worth importing. */
export function importHintText(scan: ScanResult): string | null {
  const found = scan.tools.filter((tool) => tool.found && tool.source !== "generic");
  if (found.length === 0) return null;
  const top = [...found].sort((a, b) => b.counts.sessions - a.counts.sessions)[0]!;
  const live = found.reduce((total, tool) => total + tool.counts.livePanes, 0);
  const parts = top.counts.sessions > 0 ? [`${SOURCE_LABEL[top.source]} (${number(top.counts.sessions)})`] : [];
  if (live > 0) parts.push(`${live} live ${live === 1 ? "pane" : "panes"}`);
  return parts.length > 0 ? `Found ${parts.join(" and ")}.` : `Found ${SOURCE_LABEL[top.source]}.`;
}

export const CHOICE_LABEL: Record<ConflictChoice, string> = { keep_both: "Keep both", replace: "Replace", skip: "Skip" };
const NEXT_CHOICE: Record<ConflictChoice, ConflictChoice> = { keep_both: "replace", replace: "skip", skip: "keep_both" };
export function nextChoice(choice: ConflictChoice): ConflictChoice {
  return NEXT_CHOICE[choice];
}

export type PreviewGroupId = "live" | "mcp" | "skills" | "history";
export interface PreviewGroup {
  id: PreviewGroupId;
  title: string;
  count: number;
  items: PreviewItem[];
}

const GROUP_OF: Record<PreviewItem["kind"], PreviewGroupId> = {
  live_pane: "live", mcp: "mcp", config: "mcp", skill: "skills", agent: "skills", rabbit: "skills", project: "history", worktree: "history", transcript_batch: "history",
};
const GROUP_TITLE: Record<PreviewGroupId, string> = { live: "Live sessions", mcp: "MCPs & secrets", skills: "Skills & agents", history: "History & projects" };

/** The four review cards (87.6): rejected items never count; they are listed under Details. */
export function previewGroups(items: readonly PreviewItem[]): PreviewGroup[] {
  const order: PreviewGroupId[] = ["live", "mcp", "skills", "history"];
  return order.map((id) => {
    const members = items.filter((item) => GROUP_OF[item.kind] === id && !item.rejected);
    const count = id === "history"
      ? members.filter((item) => item.kind === "transcript_batch").reduce((sum, item) => sum + item.count, 0)
      : members.reduce((sum, item) => sum + item.count, 0);
    return { id, title: GROUP_TITLE[id], count, items: members };
  }).filter((group) => group.items.length > 0);
}

/** "284 MB" for the history line. */
export function formatSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1).replace(/\.0$/, "")} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

/** Overall percentage for "84% · 1,842 / 2,192". */
export function runPercent(run: ImportRun): number {
  return run.progress.total > 0 ? Math.min(100, Math.floor((run.progress.done / run.progress.total) * 100)) : 0;
}

export function runHeadline(run: ImportRun): string {
  return `${runPercent(run)}% · ${number(run.progress.done)} / ${number(run.progress.total)}`;
}

/** Never "0 imported" shown as success (spec 2798 §4.2). */
export function runOutcome(run: ImportRun): string {
  const { imported, skipped, failed } = run.counts;
  if (imported === 0 && failed > 0) return "Nothing imported";
  return `Imported ${imported}, skipped ${skipped}, failed ${failed}`;
}

export function itemPill(item: ImportRunItem): { tone: PillTone; label: string } {
  if (item.status === "running") return { tone: "info", label: "Streaming…" };
  if (item.status === "imported" && item.needsVault > 0) return { tone: "needs-you", label: "Needs key" };
  if (item.status === "imported") return { tone: "done", label: "Done" };
  if (item.status === "failed") return { tone: "failed", label: "Failed" };
  if (item.status === "undone") return { tone: "neutral", label: item.kind === "live_pane" ? "Detached" : "Undone" };
  if (item.status === "skipped") return { tone: "neutral", label: "Skipped" };
  return { tone: "neutral", label: "Up next" };
}

/** "240 / 284 MB · 18 MB/s · SHA-256" while an archive streams. */
export function itemDetail(item: ImportRunItem): string {
  if (item.error) return item.error;
  const progress = item.progress;
  if (item.status === "running" && progress && progress.unit === "bytes") {
    const rate = progress.ratePerSec ? ` · ${Math.round(progress.ratePerSec / 1e6)} MB/s` : "";
    return `${Math.round(progress.done / 1e6)} / ${formatSize(progress.total)}${rate} · SHA-256`;
  }
  return item.summary;
}

export interface HarnessRow {
  label: string;
  sessions: number;
  pct: number;
}

/** Top three tools, then the rest merged ("OpenCode + Antigravity"), as in 87.8. */
export function harnessRows(report: Extract<WelcomeReport, { status: "ready" }>): HarnessRow[] {
  const sorted = [...report.harnesses].sort((a, b) => b.sessions - a.sessions);
  const total = sorted.reduce((sum, row) => sum + row.sessions, 0);
  const pct = (sessions: number) => (total > 0 ? Math.round((sessions / total) * 100) : 0);
  const short = (source: ImportSource) => SOURCE_LABEL[source].replace(/ \(agy\)$/, "");
  const head = sorted.slice(0, 3).map((row) => ({ label: short(row.source), sessions: row.sessions, pct: pct(row.sessions) }));
  const rest = sorted.slice(3);
  if (rest.length === 0) return head;
  const sessions = rest.reduce((sum, row) => sum + row.sessions, 0);
  return [...head, { label: rest.map((row) => short(row.source)).join(" + "), sessions, pct: pct(sessions) }];
}

/** "Claude 1,240 · Codex 418 · Cursor 214". */
export function harnessLine(report: Extract<WelcomeReport, { status: "ready" }>): string {
  return [...report.harnesses].sort((a, b) => b.sessions - a.sessions).slice(0, 3)
    .map((row) => `${SOURCE_LABEL[row.source].split(" ")[0]} ${number(row.sessions)}`).join(" · ");
}

export const FINDING_TAG: Record<"strong" | "quick_win" | "opportunity", { label: string; tone: PillTone }> = {
  strong: { label: "Strong", tone: "done" }, quick_win: { label: "Quick win", tone: "needs-you" }, opportunity: { label: "Opportunity", tone: "info" },
};

export interface ImportSummary {
  tools: number;
  livePanes: number;
  skills: number;
  sessions: number;
}

/** "Imported 5 tools · 6 live panes · 28 skills · 1,970 sessions." (87.9 banner) */
export function importSummaryText(summary: ImportSummary): string {
  return `Imported ${summary.tools} tools · ${summary.livePanes} live panes · ${summary.skills} skills · ${summary.sessions.toLocaleString("en-US")} sessions.`;
}

/** "$1,840" from minor units. */
export function formatMoney(minor: number): string {
  return `$${number(Math.round(minor / 100))}`;
}
