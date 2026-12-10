import {
  ACTIVE_BROWSER_RUN_STATES, browserDecisionsFor, type BrowserAgentAccess, type BrowserApproval, type BrowserDecision, type BrowserPreapprovalGroup,
  type BrowserRun, type BrowserRunState, type BrowserRunStep, type RoutineBrowserPreapproval,
} from "@matrix-os/contracts/browser-runs";
import type { PillTone } from "@matrix-os/studio-ui";

/**
 * Agent browser use (Figma 84, 20.3): one state table for the run card, the control banner, the
 * Agent browser panel, the Browsers tiles and Settings. Pure; ported from WS-9's run-copy (logic, not UI).
 */

export type RunAction = "allow" | "not_now" | "watch" | "take_control" | "stop" | "review" | "hand_back" | "open" | "steps" | "retry" | "skip";

export const RUN_ACTION_LABELS: Record<RunAction, string> = {
  allow: "Allow", not_now: "Not now", watch: "Watch", take_control: "Take control", stop: "Stop", review: "Review", hand_back: "Hand back",
  open: "Open in Browser", steps: "Steps", retry: "Retry", skip: "Skip this site",
};

export interface RunCopy {
  pill: string;
  tone: PillTone;
  /** The line under the live view. */
  line: string | null;
  actions: RunAction[];
  /** Orange border: the run waits on the owner. */
  attention: boolean;
  /** Shows the live view (queued and first-use cards don't). */
  live: boolean;
}

/** "2m 10s", "41s", "1h 5m". */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function runDuration(run: BrowserRun): string | null {
  return run.endedAt ? formatDuration(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : null;
}

/** "codex · Main computer · Agents profile". */
export function runWhere(run: BrowserRun): string {
  return `${run.actorLabel} · ${run.computerName} · Agents profile`;
}

/** The harness mark for the run's actor ("codex", "claude", …), or "matrix" for rabbits. */
export function actorAgent(run: BrowserRun): string {
  if (run.actor.kind === "chat_agent") return run.actor.harness;
  return run.actor.kind === "swarm_child" ? run.actorLabel.split(/[\s·]/)[0] ?? "agent" : "matrix";
}

/** The chat a run belongs to, if any. */
export function runChatId(run: BrowserRun): string | null {
  return "chatId" in run.actor && typeof run.actor.chatId === "string" ? run.actor.chatId : null;
}

/** "Sign-in", "2FA", "CAPTCHA" or "Verification". */
export function handoffNoun(approval: BrowserApproval | null): string {
  const title = approval?.title ?? "";
  if (/\b2fa\b|two-factor|one-time code/i.test(title)) return "2FA";
  if (/captcha/i.test(title)) return "CAPTCHA";
  if (approval?.riskClass === "sign_in") return "Sign-in";
  return "Verification";
}

function firstClause(text: string | null): string | null {
  if (!text) return null;
  const head = text.split(" · ")[0]!.trim();
  return head ? head.charAt(0).toLowerCase() + head.slice(1) : null;
}

/** The spec 2787 state table as the run card shows it (84.1–84.8). */
export function runCopy(run: BrowserRun, options: { canTakeControl?: boolean } = {}): RunCopy {
  const control = options.canTakeControl !== false;
  const state: BrowserRunState = run.state;
  switch (state) {
    case "first_use":
      return { pill: "First browser task", tone: "brand", line: "Uses your Agents profile. Risky steps ask first.", actions: ["allow", "not_now"], attention: false, live: false };
    case "queued": {
      const q = run.queue;
      const line = q ? `${q.busyWindows}/${q.totalWindows} windows busy · ${q.position === 1 ? "queued next" : `#${q.position} in queue`}` : null;
      return { pill: "Waiting for a browser", tone: "neutral", line, actions: ["stop"], attention: false, live: false };
    }
    case "browsing":
      return { pill: "Browsing", tone: "working", line: run.lastStep, actions: control ? ["watch", "take_control", "stop"] : ["watch", "stop"], attention: false, live: true };
    case "waiting_approval":
      return { pill: "Needs your approval", tone: "needs-you", line: run.lastStep ?? run.approval?.title ?? null, actions: ["review", "stop"], attention: true, live: true };
    case "handoff": {
      const noun = handoffNoun(run.approval);
      const pill = noun === "Sign-in" ? "Sign-in needed" : "Verification needed";
      if (!control) return { pill, tone: "needs-you", line: `${noun} needed · you can't finish it from here yet`, actions: ["skip", "stop"], attention: true, live: true };
      return { pill, tone: "needs-you", line: run.lastStep ?? `${noun} required · hidden from agent`, actions: ["take_control", "stop"], attention: true, live: true };
    }
    case "owner_control":
      return { pill: "You have control", tone: "info", line: `${run.actorLabel} waits until you hand back`, actions: ["hand_back", "stop"], attention: false, live: true };
    case "done": {
      const time = runDuration(run);
      return { pill: `Done · ${run.stepCount} steps${time ? ` · ${time}` : ""}`, tone: "done", line: run.result?.summary ?? null, actions: ["open", "steps"], attention: false, live: true };
    }
    case "failed":
      return { pill: "Stopped", tone: "failed", line: run.reason, actions: ["retry", "open"], attention: false, live: true };
    case "stopped":
      return { pill: "Stopped", tone: "neutral", line: run.reason ?? "Stopped by you", actions: ["steps"], attention: false, live: false };
    case "expired":
      return { pill: "Expired", tone: "neutral", line: run.reason ?? "Waited 5 min for you", actions: ["retry"], attention: false, live: false };
    default: {
      const never: never = state;
      return never;
    }
  }
}

/** Figma `Browser/Run card` button weights: the first action carries the weight, the rest are quiet. */
export function actionVariant(state: BrowserRunState, action: RunAction, index: number): "primary" | "outline" | "ghost" {
  if (index !== 0) return "ghost";
  if (action === "allow" || action === "review" || action === "hand_back" || (action === "take_control" && state === "handoff")) return "primary";
  return action === "watch" || action === "retry" || action === "open" || action === "skip" ? "outline" : "ghost";
}

export type BannerMode = "agent" | "you" | "waiting" | "handoff" | "ended" | "queued";

export interface BannerCopy { mode: BannerMode; text: string; actions: RunAction[]; primary: RunAction | null }

/**
 * The control strip above a watched window (84.0 `Browser/Control bar`). `wide` is the Browser tab form
 * (20.3: "ux-pass · codex is driving this tab from Main computer"); the right panel uses the short one.
 */
export function bannerCopy(run: BrowserRun, wide = false, canTakeControl = true): BannerCopy {
  switch (run.state) {
    case "browsing":
      return {
        mode: "agent", actions: canTakeControl ? ["watch", "take_control", "stop"] : ["watch", "stop"], primary: canTakeControl ? "take_control" : null,
        text: wide ? `${run.actorLabel} is driving this tab from ${run.computerName}` : `${run.actorLabel} browsing · ${run.computerName}`,
      };
    case "waiting_approval":
      return { mode: "waiting", actions: canTakeControl ? ["review", "take_control", "stop"] : ["review", "stop"], primary: "review", text: `Waiting for you · ${firstClause(run.lastStep) ?? "a risky step"}` };
    case "handoff":
      return { mode: "handoff", actions: canTakeControl ? ["take_control", "stop"] : ["skip", "stop"], primary: canTakeControl ? "take_control" : null, text: `${handoffNoun(run.approval)} needed · you only` };
    case "owner_control":
      return { mode: "you", actions: ["hand_back", "stop"], primary: "hand_back", text: `You have control · ${run.actorLabel} paused` };
    case "first_use":
      return { mode: "waiting", actions: ["allow", "not_now"], primary: "allow", text: `Let agents use the browser on ${run.computerName}?` };
    case "queued":
      return { mode: "queued", actions: ["stop"], primary: null, text: `Waiting for a browser on ${run.computerName}` };
    default:
      return { mode: "ended", actions: ["steps"], primary: null, text: runCopy(run).pill };
  }
}

/** Approval buttons in Figma order (84.2, 84.3). Purchases and deletes read "Approve once". */
export function decisionLabel(decision: BrowserDecision, offersChatGrant: boolean): string {
  switch (decision) {
    case "allow_once": return offersChatGrant ? "Approve" : "Approve once";
    case "allow_in_chat": return "Approve for this chat";
    case "not_now": return "Not now";
    case "cancel": return "Cancel";
    default: {
      const never: never = decision;
      return never;
    }
  }
}

/** The decisions a pending approval offers, in order, with whether the chat grant is among them. */
export function approvalDecisions(approval: BrowserApproval): { decisions: BrowserDecision[]; chatGrant: boolean } {
  const decisions = browserDecisionsFor(approval.riskClass);
  return { decisions, chatGrant: decisions.includes("allow_in_chat") };
}

/** "$412.30" from minor units. One formatter per currency (bounded). */
const MAX_FORMATTERS = 16;
const formatters = new Map<string, Intl.NumberFormat>();
export function formatMoney(amountMinor: number, currency: string): string {
  let formatter = formatters.get(currency);
  if (!formatter) {
    if (formatters.size >= MAX_FORMATTERS) formatters.delete(formatters.keys().next().value!);
    formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
    formatters.set(currency, formatter);
  }
  return formatter.format(amountMinor / 100);
}

/** "united.com/en/us/fsr/choose-flights". */
export function displayRunUrl(url: string | null): string | null {
  return url ? url.replace(/^https?:\/\//, "").replace(/\/$/, "") : null;
}

/** "0.9s"; "now" while running; "—" when the step has no time. */
export function stepTime(step: Pick<BrowserRunStep, "state" | "durationMs">): string {
  if (step.state === "running") return "now";
  if (step.durationMs === null) return "—";
  return `${(Math.round(step.durationMs / 100) / 10).toFixed(1)}s`;
}

/** "codex clicks “Select”": the running step as the cursor label on the live page (84.1, 20.3). */
export function cursorLabel(run: BrowserRun, steps: readonly BrowserRunStep[]): string | null {
  const running = [...steps].reverse().find((step) => step.state === "running");
  if (!running) return null;
  const target = running.targetLabel.split(" · ")[0];
  const verb = running.verb.toLowerCase();
  return `${run.actorLabel} ${/(ed|s)$/.test(verb) ? verb : `${verb}s`} ${target}`;
}

/** The run a panel follows: a pinned run, else the newest active one, else the newest. */
export function followedRun(runs: readonly BrowserRun[], pinned: string | null): BrowserRun | null {
  const byPin = pinned ? runs.find((run) => run.runId === pinned) : undefined;
  if (byPin) return byPin;
  const newest = [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return newest.find((run) => isActive(run)) ?? newest[0] ?? null;
}

export function isActive(run: BrowserRun): boolean {
  return ACTIVE_BROWSER_RUN_STATES.includes(run.state);
}

export interface ComputerRunGroup { computerId: string; computerName: string; slot: string; live: BrowserRun[]; queued: BrowserRun[] }

/** Runs grouped by computer in first-seen order; queued runs after live ones (84.15). */
export function groupByComputer(runs: ReadonlyArray<{ run: BrowserRun; slot: string }>): ComputerRunGroup[] {
  const groups = new Map<string, ComputerRunGroup>();
  for (const { run, slot } of runs) {
    const key = `${slot}|${run.computerId}`;
    const group = groups.get(key) ?? { computerId: run.computerId, computerName: run.computerName, slot, live: [], queued: [] };
    (run.state === "queued" ? group.queued : group.live).push(run);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** "2 of 2 browser windows · Starter". */
export function capacityLine(group: ComputerRunGroup, access: BrowserAgentAccess | undefined): string {
  if (!access) return `${group.live.filter((run) => isActive(run)).length} browsing`;
  const kind = access.computerKind ? ` · ${access.computerKind}` : "";
  return `${access.windowsInUse} of ${access.windowCap} browser windows${kind}`;
}

/** "Starter · 2/2 windows · 1 queued" (84.16). */
export function accessLine(row: BrowserAgentAccess): string {
  const parts: string[] = [];
  if (row.computerKind) parts.push(row.computerKind);
  const plural = row.windowCap === 1 ? "window" : "windows";
  parts.push(row.windowsInUse > 0 ? `${row.windowsInUse}/${row.windowCap} ${plural}` : `${row.windowCap} ${plural}`);
  if (row.online === false) parts.push("offline");
  else if (row.queued) parts.push(`${row.queued} queued`);
  if (row.state === "unset") parts.push("not asked yet");
  return parts.join(" · ");
}

const PREAPPROVAL_VERBS: Record<RoutineBrowserPreapproval["actionClass"], string> = {
  submit: "Submit forms on", send: "Send on", download: "Download from", delete: "Delete on", purchase: "Buy on",
};

/** "Submit forms on web.dev · Download from vercel.com". */
export function preapprovalLine(group: BrowserPreapprovalGroup): string {
  return group.items.map((item) => {
    const cap = item.actionClass === "purchase" && item.maxAmountMinor !== undefined && item.currency ? ` up to ${formatMoney(item.maxAmountMinor, item.currency)}` : "";
    return `${PREAPPROVAL_VERBS[item.actionClass]} ${item.origin}${cap}`;
  }).join(" · ");
}

/** Counts for the Running filter chip (84.15 "Browsers 4"): runs that are not finished. */
export function liveCount(runs: readonly BrowserRun[]): number {
  return runs.filter((run) => isActive(run) || run.state === "done").length;
}

/** The DOM id of a run's approval card, so Review can focus it. */
export function approvalElementId(runId: string): string {
  return `browser-approval-${runId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** A gateway error code, read off a thrown client error. */
export function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string") return (error as { code: string }).code;
  return "unavailable";
}

/** Short, safe copy for a failed run action (never the raw server message). */
export function actionErrorMessage(action: RunAction | "decide", code: string): string {
  if (code === "stale_approval" || code === "conflict") return "That run changed. It's up to date now.";
  if (code === "forbidden" && (action === "take_control" || action === "hand_back" || action === "decide")) return "Only your signed-in session can do that.";
  if (code === "no_access") return "Agents can't use the browser on that computer.";
  if (code === "browser_unavailable") return "That computer's browser isn't running.";
  if (code === "rate_limited") return "Too many tries. Wait a moment.";
  return "Couldn't reach that computer. Try again.";
}
