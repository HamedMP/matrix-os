import { canonicalAssistantOutputMessages } from "@matrix-os/contracts";
import type { CanonicalChatMessage, CanonicalChatRun, CanonicalProviderCatalog } from "@matrix-os/contracts";
import type { ChatReplyMetaProps } from "./ChatReplyMeta.js";

/** The run behind one settled reply: what it ran on and how long it took. */
export interface ChatReplyRun {
  instanceId: string;
  model: string;
  durationMs?: number;
}

/** Replies are capped by the transcript window the host already loaded; this only bounds a malformed input. */
const MAX_REPLIES = 500;

function hasText(message: CanonicalChatMessage): boolean {
  return message.parts.some((part) => part.type === "text" && part.text.trim().length > 0);
}

function runDuration(run: CanonicalChatRun): number | undefined {
  const started = run.startedAt ? Date.parse(run.startedAt) : Number.NaN;
  const completed = run.completedAt ? Date.parse(run.completedAt) : Number.NaN;
  const duration = completed - started;
  return Number.isFinite(duration) && duration >= 0 ? duration : undefined;
}

/**
 * Figma 34.12 / 3b.3 reply meta: the settled reply of each completed run (its last assistant message with text), keyed
 * by message id, with the run's model and started→completed time from the canonical run. A run that is still going,
 * failed or was stopped has no entry, so the meta row never shows on a streaming turn.
 */
export function chatReplyRuns(detail: { messages: readonly CanonicalChatMessage[]; runs: readonly CanonicalChatRun[] } | null | undefined): ReadonlyMap<string, ChatReplyRun> {
  const replies = new Map<string, ChatReplyRun>();
  if (!detail) return replies;
  const settled = new Map(detail.runs.filter((run) => run.status === "completed" && (run.outcome ?? "completed") === "completed").map((run) => [run.id, run]));
  if (settled.size === 0) return replies;
  const last = new Map<string, CanonicalChatMessage>();
  for (const message of canonicalAssistantOutputMessages(detail.messages)) {
    if (message.role !== "assistant" || !message.runId || !settled.has(message.runId) || !hasText(message)) continue;
    const previous = last.get(message.runId);
    if (!previous || message.seq > previous.seq) last.set(message.runId, message);
  }
  for (const [runId, message] of last) {
    if (replies.size >= MAX_REPLIES) break;
    const run = settled.get(runId)!;
    const durationMs = runDuration(run);
    replies.set(message.id, { instanceId: run.instanceId, model: run.selection.model, ...(durationMs !== undefined ? { durationMs } : {}) });
  }
  return replies;
}

/**
 * The meta row's parts for one reply: the model as the picker names it (the catalog's display name) and the run time.
 * A model the catalog does not name is left out rather than shown as its internal id. Null when the reply has no run.
 */
export function chatReplyMetaFor(run: ChatReplyRun | undefined, catalog: CanonicalProviderCatalog | null | undefined): Pick<ChatReplyMetaProps, "model" | "durationMs"> | null {
  if (!run) return null;
  const model = catalog?.instances.find((instance) => instance.id === run.instanceId)?.models.find((candidate) => candidate.id === run.model)?.displayName;
  return { ...(model ? { model } : {}), ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}) };
}
