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

export type TranscriptItem =
  | { kind: "user"; id: string; text: string }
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
    const steps = canonicalChatToolActivities(run, detail.activities).filter((activity) => activity.kind !== "phase").map(workStep);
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
      items.push({ kind: "assistant", id: message.id, text, streaming, ...(last && !streaming ? { meta: `${model} · ${elapsed}` } : {}) });
    });
    if (run.status === "failed") {
      const error = [...detail.activities].filter((activity) => activity.type === "run.error" && activity.runId === run.id)
        .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0)).at(-1);
      const presentation = canonicalChatFailurePresentation(error?.type === "run.error" ? error.error : undefined);
      items.push({ kind: "notice", id: `${run.id}:notice`, turnId, tone: "failed", message: presentation.message, actions: presentation.actions });
    } else if (run.status === "aborted") {
      items.push({ kind: "notice", id: `${run.id}:notice`, turnId, tone: "stopped", message: "Stopped.", actions: [] });
    }
  };

  for (const message of messages) {
    if (message.role === "user") {
      const text = messageText(message);
      if (text.trim()) items.push({ kind: "user", id: message.id, text });
      const turn = turnsByInput.get(message.id) ?? (message.turnId ? detail.turns.find((candidate) => candidate.id === message.turnId) : undefined);
      if (turn) pushTurnOutput(turn.id);
    } else if (message.role === "assistant" && !shownReplies.has(message.id) && !message.turnId) {
      const text = messageText(message);
      if (text.trim()) items.push({ kind: "assistant", id: message.id, text, streaming: false });
    }
  }
  return items;
}

/** "opencode:big-pickle" -> "big-pickle", "claude-opus-5" -> "claude-opus-5". */
export function modelFallbackLabel(model: string): string {
  const at = model.indexOf(":");
  return at >= 0 ? model.slice(at + 1) : model;
}

/** The tab and sidebar status for a chat. */
export function chatTabStatus(detail: Pick<ChatDetail, "runs">): AgentStatus {
  const runs = [...latestRuns(detail).values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = runs[0];
  if (!latest) return "idle";
  if (latest.status === "waiting_for_approval" || latest.status === "waiting_for_input") return "needs-you";
  if (isRunActive(latest)) return "working";
  if (latest.status === "failed") return "failed";
  if (latest.status === "completed") return "done";
  return "idle";
}
