import {
  ACTIVE_BROWSER_RUN_STATES, type BrowserAgentAccess, type BrowserApproval, type BrowserDecision, type BrowserRun, type BrowserRunState,
} from "@matrix-os/contracts/browser-runs";
import type { PillTone } from "../studio/primitives/primitive-model.js";
import { formatMoney, normalizeBrowserComputerId } from "./format.js";

/** Actions a run card can offer; the card renders them in this order. */
export type RunCardAction = "allow" | "not_now" | "watch" | "take_control" | "open_window" | "stop" | "review" | "hand_back" | "open" | "steps" | "retry" | "wake" | "skip";

/** Figma `Browser/Run card` button weights: one dark primary, one outlined, the rest quiet. */
export type RunActionWeight = "primary" | "outline" | "ghost";

export interface RunCardCopy {
  /** Status pill text. Status is never colour alone. */
  pill: string;
  tone: PillTone;
  /** The foot line under the live view. */
  line: string | null;
  actions: RunCardAction[];
  /** The card asks for the owner (orange border): waiting approval and hand-offs. */
  attention: boolean;
  /** Whether the card shows the live view (queued and first-use cards don't). */
  live: boolean;
}

export const RUN_ACTION_LABELS: Record<RunCardAction, string> = {
  allow: "Allow", not_now: "Not now", watch: "Watch", take_control: "Take control", open_window: "Open window", stop: "Stop", review: "Review", hand_back: "Hand back",
  open: "Open in Browser", steps: "Steps", retry: "Retry", wake: "Wake", skip: "Skip this site",
};

const PRIMARY_ACTIONS: ReadonlySet<RunCardAction> = new Set(["allow", "review", "hand_back"]);
const OUTLINE_ACTIONS: ReadonlySet<RunCardAction> = new Set(["watch", "retry", "open", "skip"]);

/** The weight of `action` on a card in `state` (84.0): Take control is primary only on a hand-off. */
export function runActionWeight(state: BrowserRunState, action: RunCardAction, index: number): RunActionWeight {
  if (index !== 0) return "ghost";
  if (PRIMARY_ACTIONS.has(action) || (action === "take_control" && state === "handoff")) return "primary";
  return OUTLINE_ACTIONS.has(action) ? "outline" : "ghost";
}

/** "2m 10s", "41s", "1h 5m". */
export function formatRunDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function runDuration(run: BrowserRun): string | null {
  if (!run.endedAt) return null;
  return formatRunDuration(Date.parse(run.endedAt) - Date.parse(run.startedAt));
}

/**
 * Collapsible work summary above a Chat browser run (Figma 84.1 / 84.6):
 * "Working for 41s · 6 steps" while browsing, "Worked for 2m 10s · 14 steps" once done.
 */
export function runWorkDisclosure(run: BrowserRun, nowMs: number): string | null {
  if (run.state !== "browsing" && run.state !== "done") return null;
  const startMs = Date.parse(run.startedAt);
  if (!Number.isFinite(startMs)) return null;
  const endMs = run.state === "done" && run.endedAt ? Date.parse(run.endedAt) : nowMs;
  if (!Number.isFinite(endMs)) return null;
  const duration = formatRunDuration(Math.max(0, endMs - startMs));
  const verb = run.state === "done" ? "Worked for" : "Working for";
  const steps = run.stepCount > 0 ? ` · ${run.stepCount === 1 ? "1 step" : `${run.stepCount} steps`}` : "";
  return `${verb} ${duration}${steps}`;
}

/** "codex · Main computer · Agents profile". */
export function runWhere(run: BrowserRun): string {
  return `${run.actorLabel} · ${run.computerName} · Agents profile`;
}

/** "$412.30", or null when the approval carries no amount. */
export function approvalAmount(approval: BrowserApproval): string | null {
  if (approval.amountMinor === undefined || !approval.currency) return null;
  return formatMoney(approval.amountMinor, approval.currency);
}

/** What the owner is asked to do on a hand-off: "2FA", "CAPTCHA", "Sign-in" or "Verification". */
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

/**
 * A hand-off where no Browser can show the agent's window yet: say so plainly (never point at a Browser
 * that would open the owner's own pages instead). The card offers Skip and Stop.
 */
export function handoffElsewhere(run: BrowserRun): string {
  return `${handoffNoun(run.approval)} needed · you can't finish it from here yet`;
}

/** The approval and Needs you note for the same case. */
export const HANDOFF_UNAVAILABLE_NOTE = "You can't finish this step from here yet. Skip this site or stop the run.";

/**
 * The state table of spec 2787 browser-use §States: one source for card, live view, Activity and mobile.
 * `canTakeControl: false` is a host with no window for the owner to act in: Take control is hidden.
 */
export function runCardCopy(run: BrowserRun, options: { computerOnline?: boolean; canTakeControl?: boolean } = {}): RunCardCopy {
  const state: BrowserRunState = run.state;
  const control = options.canTakeControl !== false;
  switch (state) {
    case "first_use":
      return { pill: "First browser task", tone: "brand", line: "Uses your Agents profile. Risky steps ask first.", actions: ["allow", "not_now"], attention: false, live: false };
    case "queued": {
      if (options.computerOnline === false) {
        return { pill: "Queued", tone: "neutral", line: `${run.computerName} is offline`, actions: ["wake", "stop"], attention: false, live: false };
      }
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
      // No window to act in on this host: say where to finish it, and offer Skip or Stop, never a dead end.
      if (!control) return { pill, tone: "needs-you", line: handoffElsewhere(run), actions: ["skip", "stop"], attention: true, live: true };
      return { pill, tone: "needs-you", line: run.lastStep ?? `${noun} required · hidden from agent`, actions: ["take_control", "stop"], attention: true, live: true };
    }
    case "owner_control":
      return {
        pill: "You have control",
        tone: "info",
        line: `${run.actorLabel} waits until you hand back`,
        actions: control ? ["hand_back", "open_window", "stop"] : ["hand_back", "stop"],
        attention: false,
        live: true,
      };
    case "done": {
      const time = runDuration(run);
      return {
        pill: `Done · ${run.stepCount} steps${time ? ` · ${time}` : ""}`, tone: "done", line: run.result?.summary ?? null,
        actions: ["open", "steps"], attention: false, live: true,
      };
    }
    case "failed":
      return { pill: "Failed", tone: "failed", line: run.reason, actions: ["retry", "open"], attention: false, live: true };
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

export type ControlBarMode = "agent" | "you" | "waiting" | "handoff" | "ended" | "queued";

export interface ControlBarCopy {
  mode: ControlBarMode;
  text: string;
  actions: RunCardAction[];
  /** The dark button; in a control bar Take control is primary while the agent browses. */
  primary: RunCardAction | null;
}

/**
 * Figma `Browser/Control bar` (84.0): the strip above a watched window. `wide` is the Browser tab form
 * ("codex is browsing in this window on Main computer · Agents profile"); the right panel uses the short one.
 */
export function controlBarCopy(
  run: BrowserRun,
  wide = false,
  canTakeControl = true,
  accessState?: BrowserAgentAccess["state"] | null,
): ControlBarCopy {
  switch (run.state) {
    case "browsing":
      return {
        mode: "agent", actions: canTakeControl ? ["watch", "take_control", "stop"] : ["watch", "stop"], primary: canTakeControl ? "take_control" : null,
        text: wide ? `${run.actorLabel} is browsing in this window on ${run.computerName} · Agents profile` : `${run.actorLabel} browsing · ${run.computerName}`,
      };
    case "waiting_approval":
      return {
        mode: "waiting", actions: canTakeControl ? ["review", "take_control", "stop"] : ["review", "stop"], primary: "review",
        text: `Waiting for you · ${firstClause(run.lastStep) ?? "a risky step"}`,
      };
    case "handoff":
      if (!canTakeControl) return { mode: "handoff", actions: ["skip", "stop"], primary: null, text: handoffElsewhere(run) };
      return { mode: "handoff", actions: ["take_control", "stop"], primary: "take_control", text: `${handoffNoun(run.approval)} needed · you only` };
    case "owner_control":
      return { mode: "you", actions: ["hand_back", "stop"], primary: "hand_back", text: `You have control · ${run.actorLabel} paused` };
    case "first_use":
      if (accessState === "allowed" || accessState === null) {
        return { mode: "queued", actions: ["stop"], primary: null, text: `Waiting for a browser on ${run.computerName}` };
      }
      if (accessState === "denied") {
        return { mode: "ended", actions: ["stop"], primary: null, text: `Agent access is off on ${run.computerName}` };
      }
      return { mode: "waiting", actions: ["allow", "not_now"], primary: "allow", text: `Let agents use the browser on ${run.computerName}?` };
    case "queued":
      return { mode: "queued", actions: ["stop"], primary: null, text: `Waiting for a browser on ${run.computerName}` };
    default:
      return { mode: "ended", actions: ["steps"], primary: null, text: runCardCopy(run).pill };
  }
}

/** Approval buttons in Figma order (84.0 `Browser/Approval`). Purchases and deletes read "Approve once". */
export function approvalDecisionLabel(decision: BrowserDecision, offersChatGrant: boolean): string {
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

const LIVE_WINDOW_STATES: readonly BrowserRunState[] = ["browsing", "waiting_approval", "handoff", "owner_control"];

/**
 * The run the right panel follows: a pinned run, else the newest active run holding a window (skipping stale
 * `first_use` rows once the computer's stored access is already allowed or denied), else queued, else newest.
 */
export function followedRun(
  runs: readonly BrowserRun[],
  pinned: string | null,
  options: { accessState?: BrowserAgentAccess["state"] | null } = {},
): BrowserRun | null {
  const byPin = pinned ? runs.find((run) => run.runId === pinned) : undefined;
  if (byPin) return byPin;
  const newest = [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  if (options.accessState === "unset") {
    return newest.find((run) => ACTIVE_BROWSER_RUN_STATES.includes(run.state)) ?? newest[0] ?? null;
  }
  const staleFirstUse = options.accessState === "allowed" || options.accessState === "denied";
  const eligible = staleFirstUse ? newest.filter((run) => run.state !== "first_use") : newest;
  return (
    eligible.find((run) => LIVE_WINDOW_STATES.includes(run.state))
    ?? eligible.find((run) => ACTIVE_BROWSER_RUN_STATES.includes(run.state))
    ?? eligible[0]
    ?? newest[0]
    ?? null
  );
}

export interface ComputerRunGroup { computerId: string; computerName: string; live: BrowserRun[]; queued: BrowserRun[] }

/** Within each computer, queued runs come after the live ones (84.15). */
export function groupRunsByComputer(runs: readonly BrowserRun[], computerOrder?: readonly string[]): ComputerRunGroup[] {
  const groups = new Map<string, ComputerRunGroup>();
  for (const run of runs) {
    const computerId = normalizeBrowserComputerId(run.computerId) ?? run.computerId;
    const group = groups.get(computerId) ?? { computerId, computerName: run.computerName, live: [], queued: [] };
    (run.state === "queued" ? group.queued : group.live).push(run);
    groups.set(computerId, group);
  }
  const ordered = [...groups.values()];
  if (!computerOrder) return ordered;
  const ranks = new Map(computerOrder.map((id, rank) => [id, rank]));
  return ordered.sort((a, b) => {
    const rankA = ranks.get(a.computerId) ?? computerOrder.length;
    const rankB = ranks.get(b.computerId) ?? computerOrder.length;
    return rankA - rankB || a.computerId.localeCompare(b.computerId);
  });
}

/** Whether the live view should show input affordances (only while the owner has control). */
export function acceptsOwnerInput(run: BrowserRun): boolean {
  return run.state === "owner_control";
}

/** Whether the live view should poll for changes: any run that can still move. */
export function hasActiveRun(runs: readonly BrowserRun[]): boolean {
  return runs.some((run) => ACTIVE_BROWSER_RUN_STATES.includes(run.state));
}
