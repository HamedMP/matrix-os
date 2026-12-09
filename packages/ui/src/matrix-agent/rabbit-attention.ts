import { AGENT_INBOX_NEEDS_MAX_AGE_MS, type AgentInboxItem, type AgentInboxModel, type AgentInboxTarget } from "../agent-inbox-model.js";

/** The three top-bar states drawn in Figma 18.7 (3084:32753). */
export type RabbitAttentionState = "idle" | "working" | "needs";

/** The item a peek names: "fix-ci needs you · approve the test run?" (18.5 3084:32621). */
export interface RabbitNeed {
  key: string;
  title: string;
  /** The question or status line, when the agent gave one. */
  message?: string;
  /** Agent, project or computer, for information scent. */
  subline: string[];
  target?: AgentInboxTarget;
}

export interface RabbitAttention {
  state: RabbitAttentionState;
  needsCount: number;
  runningCount: number;
  /** Newest item that needs the owner; null exactly when `needsCount` is 0. */
  topNeed: RabbitNeed | null;
}

export const IDLE_RABBIT_ATTENTION: RabbitAttention = Object.freeze({ state: "idle", needsCount: 0, runningCount: 0, topNeed: null });

function timeOf(at: string | undefined): number | null {
  if (!at) return null;
  const value = Date.parse(at);
  return Number.isFinite(value) ? value : null;
}

function isFreshNeed(item: AgentInboxItem, now: number): boolean {
  if (item.group !== "needs") return false;
  // An unanswered approval or question still waits on the owner, however old.
  if (item.pill === "Approval" || item.pill === "Question") return true;
  const at = timeOf(item.at);
  // An undated need is current: dropping it would hide a real request.
  return at === null || now - at < AGENT_INBOX_NEEDS_MAX_AGE_MS;
}

/**
 * One derivation for the top-bar mark, the minimized rabbit's badge and its peek, so
 * the three can never disagree. Needs-you wins over working; an empty inbox is idle
 * (never a "0" badge).
 */
export function deriveRabbitAttention(model: AgentInboxModel | null, now: number): RabbitAttention {
  if (!model) return IDLE_RABBIT_ATTENTION;
  let needsCount = 0;
  let runningCount = 0;
  let topNeed: AgentInboxItem | null = null;
  let topAt = Number.NEGATIVE_INFINITY;
  for (const item of model.items) {
    if (item.group === "running") runningCount += 1;
    if (!isFreshNeed(item, now)) continue;
    needsCount += 1;
    const at = timeOf(item.at) ?? Number.POSITIVE_INFINITY;
    if (at > topAt) { topAt = at; topNeed = item; }
  }
  // The display list is bounded (30 per group); the model's counts cover rows it left out.
  if (model.truncated) {
    runningCount = Math.max(runningCount, model.counts.running);
    const listedNeeds = model.items.filter((item) => item.group === "needs").length;
    needsCount += Math.max(0, model.counts.needs - listedNeeds);
  }
  if (needsCount > 0 && topNeed) {
    return {
      state: "needs", needsCount, runningCount,
      topNeed: { key: topNeed.key, title: topNeed.title, subline: topNeed.subline, ...(topNeed.message ? { message: topNeed.message } : {}), ...(topNeed.target ? { target: topNeed.target } : {}) },
    };
  }
  return { state: runningCount > 0 ? "working" : "idle", needsCount: 0, runningCount, topNeed: null };
}

export function rabbitAriaLabel(attention: RabbitAttention): string {
  if (attention.state === "needs") return `Matrix agent, ${attention.needsCount} need${attention.needsCount === 1 ? "s" : ""} you`;
  if (attention.state === "working") return "Matrix agent, working";
  return "Matrix agent";
}

export function sameAttention(left: RabbitAttention, right: RabbitAttention): boolean {
  return left.state === right.state && left.needsCount === right.needsCount && left.runningCount === right.runningCount
    && left.topNeed?.key === right.topNeed?.key && left.topNeed?.title === right.topNeed?.title && left.topNeed?.message === right.topNeed?.message
    // The peek's Open goes to the target: a moved terminal or thread is a change.
    && sameTarget(left.topNeed?.target, right.topNeed?.target);
}

function sameTarget(left: AgentInboxTarget | undefined, right: AgentInboxTarget | undefined): boolean {
  if (!left || !right) return left === right;
  if (left.kind === "terminal") return right.kind === "terminal" && left.key === right.key;
  return right.kind === "thread" && left.threadId === right.threadId && left.terminalKey === right.terminalKey;
}
