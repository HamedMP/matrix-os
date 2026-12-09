import {
  canonicalChatFailurePresentation,
  canonicalChatToolActivities,
  type CanonicalChatDetailResponse,
  type CanonicalChatFailureAction,
  type CanonicalChatMessage,
  type CanonicalChatRun,
  type CanonicalToolActivity,
} from "@matrix-os/contracts";
import type { AgentStatus } from "@matrix-os/studio-ui";

/**
 * Pure view model of one chat (Figma 3b.3 / 3b.4 / 3b.5): each turn renders as the user
 * message, a work log (tool calls), the reply with "model · time", then an outcome notice.
 * Renderers only place and style these items.
 */
export type ToolKind = "read" | "search" | "command" | "edit" | "web" | "think" | "plan" | "delegate" | "image" | "tool";

export interface WorkStep {
  id: string;
  verb: string;
  target: string;
  state: "running" | "done" | "failed";
  tool: ToolKind;
  output?: string;
  /** "0.1s", "exit 1": only when the wire carries it (design fixtures today). */
  duration?: string;
}

export interface DiffItem { kind: "diff"; id: string; path: string; adds: number; dels: number; lines: { kind: "context" | "add" | "del"; number: number; text: string }[] }

export interface UserAttachment { id: string; label: string; image: boolean }

export type TranscriptItem =
  | { kind: "user"; id: string; text: string; attachments?: UserAttachment[] }
  | { kind: "work"; id: string; label: string; count: string; running: boolean; steps: WorkStep[] }
  | DiffItem
  | { kind: "assistant"; id: string; text: string; meta?: string; streaming: boolean }
  | { kind: "notice"; id: string; turnId: string; tone: "failed" | "stopped"; message: string; actions: CanonicalChatFailureAction[] };

export type ChatDetail = CanonicalChatDetailResponse;

const ACTIVE = new Set<CanonicalChatRun["status"]>(["accepted", "running", "waiting_for_approval", "waiting_for_input"]);
export const isRunActive = (run: Pick<CanonicalChatRun, "status"> | undefined) => run !== undefined && ACTIVE.has(run.status);

export function durationLabel(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** The newest attempt of each turn. */
export function latestRuns(detail: Pick<ChatDetail, "runs">): Map<string, CanonicalChatRun> {
  const byTurn = new Map<string, CanonicalChatRun>();
  for (const run of detail.runs) {
    const seen = byTurn.get(run.turnId);
    if (!seen || run.attempt > seen.attempt) byTurn.set(run.turnId, run);
  }
  return byTurn;
}

export function activeRun(detail: Pick<ChatDetail, "runs">): CanonicalChatRun | undefined {
  return [...latestRuns(detail).values()].find(isRunActive);
}

const VERB: Record<string, [string, ToolKind]> = {
  command: ["Ran", "command"],
  file_change: ["Edited", "edit"],
  web_search: ["Searched", "web"],
  reasoning: ["Thought", "think"],
  plan: ["Planned", "plan"],
  delegation: ["Delegated", "delegate"],
  image_inspection: ["Viewed", "image"],
  image_generation: ["Generated", "image"],
};
const LABEL_VERB: ReadonlyArray<[RegExp, string, ToolKind]> = [
  [/^read\b/i, "Read", "read"],
  [/^(search|grep|find|glob)/i, "Searched", "search"],
  [/^(list|ls)\b/i, "Listed", "read"],
  [/^(write|edit|patch|apply)/i, "Edited", "edit"],
  [/^(run|bash|shell|exec)/i, "Ran", "command"],
  [/^(fetch|web)/i, "Fetched", "web"],
];

export function workStep(activity: CanonicalToolActivity): WorkStep {
  const known = VERB[activity.kind];
  const fromLabel = known ? undefined : LABEL_VERB.find(([pattern]) => pattern.test(activity.label));
  const verb = known?.[0] ?? fromLabel?.[1] ?? activity.label;
  const tool = known?.[1] ?? fromLabel?.[2] ?? "tool";
  const target = activity.preview ?? (verb === activity.label ? "" : activity.label);
  const state = activity.state === "running" ? "running" : activity.state === "failed" ? "failed" : "done";
  return { id: activity.id, verb, target, state, tool, ...(activity.detail ? { output: activity.detail } : {}) };
}

function messageText(message: CanonicalChatMessage): string {
  return message.parts.flatMap((part) => (part.type === "text" ? [part.text] : part.type === "summary" ? [part.text] : [])).join("\n\n");
}

function messageAttachments(message: CanonicalChatMessage): UserAttachment[] {
  return message.parts.flatMap((part) => (part.type === "attachment_reference"
    ? [{ id: part.attachmentId, label: part.label, image: part.kind === "image" }]
    : []));
}

const MAX_DIFF_LINES = 80;
const MAX_DIFFS_PER_RUN = 4;
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Diff card data from a file change's detail when it carries a unified diff (3b.4). Returns null
 * for anything else, so a harness that reports only "Edited x" keeps the plain work-log row.
 */
export function parseUnifiedDiff(id: string, detail: string | undefined, fallbackPath?: string): DiffItem | null {
  if (!detail || !detail.includes("@@")) return null;
  const lines: DiffItem["lines"] = [];
  let path = fallbackPath ?? "";
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  let adds = 0;
  let dels = 0;
  for (const raw of detail.split("\n")) {
    if (raw.startsWith("+++ ")) { path = raw.slice(4).replace(/^b\//, "").trim() || path; inHunk = false; continue; }
    if (raw.startsWith("--- ") || raw.startsWith("diff --git") || raw.startsWith("index ")) { inHunk = false; continue; }
    const hunk = HUNK.exec(raw);
    if (hunk) { oldLine = Number(hunk[1]); newLine = Number(hunk[2]); inHunk = true; continue; }
    if (!inHunk) continue;
    if (raw.startsWith("+")) { adds += 1; if (lines.length < MAX_DIFF_LINES) lines.push({ kind: "add", number: newLine, text: raw.slice(1) }); newLine += 1; }
    else if (raw.startsWith("-")) { dels += 1; if (lines.length < MAX_DIFF_LINES) lines.push({ kind: "del", number: oldLine, text: raw.slice(1) }); oldLine += 1; }
    else if (raw.startsWith(" ") || raw === "") { if (lines.length < MAX_DIFF_LINES) lines.push({ kind: "context", number: newLine, text: raw.slice(1) }); oldLine += 1; newLine += 1; }
  }
  if (adds + dels === 0 || !path) return null;
  return { kind: "diff", id, path, adds, dels, lines };
}

export interface TranscriptOptions {
  now?: number;
  /** Display name for a model reference ("opencode:big-pickle" -> "Big Pickle"). */
  modelLabel?(model: string): string | undefined;
}

export function transcriptItems(detail: ChatDetail, options: TranscriptOptions = {}): TranscriptItem[] {
  const now = options.now ?? Date.now();
  const runs = latestRuns(detail);
  const messages = [...detail.messages].sort((a, b) => a.seq - b.seq);
  const turnsByInput = new Map(detail.turns.map((turn) => [turn.inputMessageId, turn]));
  const items: TranscriptItem[] = [];
  const shownReplies = new Set<string>();

  const pushTurnOutput = (turnId: string) => {
    const run = runs.get(turnId);
    if (!run) return;
    const activities = canonicalChatToolActivities(run, detail.activities).filter((activity) => activity.kind !== "phase");
    const steps = activities.map(workStep);
    const diffs = activities.filter((activity) => activity.kind === "file_change")
      .flatMap((activity) => parseUnifiedDiff(`${activity.id}:diff`, activity.detail, activity.previewKind === "path" ? activity.preview : undefined) ?? [])
      .slice(0, MAX_DIFFS_PER_RUN);
    const started = Date.parse(run.startedAt ?? run.createdAt);
    const ended = run.completedAt ? Date.parse(run.completedAt) : now;
    const running = isRunActive(run);
    const elapsed = durationLabel(ended - started);
    if (steps.length > 0 || running) {
      items.push({
        kind: "work", id: `${run.id}:work`, running, steps,
        label: running ? `Working for ${elapsed}` : `Worked for ${elapsed}`,
        count: steps.length === 0 ? "" : `· ${steps.length} ${steps.length === 1 ? "step" : "steps"}`,
      });
    }
    const replies = messages.filter((message) => message.role === "assistant" && message.turnId === turnId
      && (message.runId === undefined || message.runId === run.id));
    const model = options.modelLabel?.(run.selection.model) ?? modelFallbackLabel(run.selection.model);
    replies.forEach((message, index) => {
      shownReplies.add(message.id);
      const text = messageText(message);
      if (!text.trim()) return;
      const last = index === replies.length - 1;
      const streaming = message.state === "pending" && running;
      // The changes sit before the closing reply, as in 3b.4 (reply, diff, then "I want to run…").
      if (last && index > 0) items.push(...diffs.splice(0));
      items.push({ kind: "assistant", id: message.id, text, streaming, ...(last && !streaming ? { meta: `${model} · ${elapsed}` } : {}) });
    });
    items.push(...diffs);
    if (run.status === "failed") {
      const error = [...detail.activities].filter((activity) => activity.type === "run.error" && activity.runId === run.id)
        .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0)).at(-1);
      const presentation = canonicalChatFailurePresentation(error?.type === "run.error" ? error.error : undefined);
      items.push({ kind: "notice", id: `${run.id}:notice`, turnId, tone: "failed", message: presentation.message, actions: presentation.actions });
    } else if (run.status === "aborted") {
      // Only the latest turn can be run again; an older stop stays a quiet line.
      const latestTurn = detail.turns.length ? [...detail.turns].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]!.id : undefined;
      items.push({ kind: "notice", id: `${run.id}:notice`, turnId, tone: "stopped", message: "Stopped.", actions: turnId === latestTurn ? [{ kind: "retry", label: "Retry" }] : [] });
    }
  };

  for (const message of messages) {
    if (message.role === "user") {
      const text = messageText(message);
      const attachments = messageAttachments(message);
      if (text.trim() || attachments.length) items.push({ kind: "user", id: message.id, text, ...(attachments.length ? { attachments } : {}) });
      const turn = turnsByInput.get(message.id) ?? (message.turnId ? detail.turns.find((candidate) => candidate.id === message.turnId) : undefined);
      if (turn) pushTurnOutput(turn.id);
    } else if (message.role === "assistant" && !shownReplies.has(message.id) && !message.turnId) {
      const text = messageText(message);
      if (text.trim()) items.push({ kind: "assistant", id: message.id, text, streaming: false });
    }
  }
  return items;
}

const GENERIC_WAIT = /^the agent is waiting for your decision\.?$/i;
const RUN_COMMAND = /^Run (?:a )?command\s*[·:-]\s*[“"'`]?(.+?)[”"'`]?$/i;

/**
 * 3b.4 approval copy: "<harness> wants to run a command" with the command itself in the mono box.
 * Harnesses report "Run a command · “echo hi”" plus a generic "waiting for your decision" line;
 * the command moves into the box and the generic line is dropped. Other requests keep their copy.
 */
export function approvalPresentation(title: string, description: string, harness: string): { title: string; command: string } {
  // `canonicalChatApprovals` already applied the shared privacy display to both strings.
  const command = RUN_COMMAND.exec(title.trim());
  if (command) return { title: `${harness} wants to run a command`, command: command[1]!.trim() };
  if (GENERIC_WAIT.test(description.trim())) return { title: `${harness} needs your OK`, command: title };
  return { title, command: description };
}

/** "opencode:big-pickle" -> "big-pickle", "claude-opus-5" -> "claude-opus-5". */
export function modelFallbackLabel(model: string): string {
  const at = model.indexOf(":");
  return at >= 0 ? model.slice(at + 1) : model;
}

/** The tab and sidebar status for a chat. */
export function chatTabStatus(detail: Pick<ChatDetail, "runs"> & { record?: Pick<ChatDetail["record"], "latestSuccessfulCompletion"> }): AgentStatus {
  const runs = [...latestRuns(detail).values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = runs[0];
  if (!latest) return "idle";
  if (latest.status === "waiting_for_approval" || latest.status === "waiting_for_input") return "needs-you";
  if (isRunActive(latest)) return "working";
  if (latest.status === "failed") return "failed";
  // "Done" is news until the user has seen it; an acknowledged completion goes quiet.
  if (latest.status === "completed") return detail.record?.latestSuccessfulCompletion?.unacknowledged === false ? "idle" : "done";
  return "idle";
}
