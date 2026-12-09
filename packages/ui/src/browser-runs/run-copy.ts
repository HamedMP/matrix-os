import { ACTIVE_BROWSER_RUN_STATES, type BrowserRun, type BrowserRunState } from "@matrix-os/contracts/browser-runs";
import type { PillTone } from "../studio/primitives/primitive-model.js";

/** Actions a run card can offer; the card renders them in this order. */
export type RunCardAction = "allow" | "not_now" | "watch" | "take_control" | "stop" | "review" | "hand_back" | "open" | "steps" | "retry" | "wake";

export interface RunCardCopy {
  /** Status pill text. Status is never colour alone. */
  pill: string;
  tone: PillTone;
  /** One line under the title. */
  line: string | null;
  actions: RunCardAction[];
}

export const RUN_ACTION_LABELS: Record<RunCardAction, string> = {
  allow: "Allow", not_now: "Not now", watch: "Watch", take_control: "Take control", stop: "Stop", review: "Review", hand_back: "Hand back",
  open: "Open in Browser", steps: "Steps", retry: "Retry", wake: "Wake",
};

function duration(run: BrowserRun): string | null {
  if (!run.endedAt) return null;
  const seconds = Math.max(0, Math.round((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)} min`;
}

/** The state table of spec 2787 browser-use §3: one source for card, live view, Activity and mobile. */
export function runCardCopy(run: BrowserRun, options: { computerOnline?: boolean } = {}): RunCardCopy {
  const state: BrowserRunState = run.state;
  switch (state) {
    case "first_use":
      return { pill: "First browser task", tone: "info", line: `Let agents use the browser on ${run.computerName}?`, actions: ["allow", "not_now"] };
    case "queued": {
      if (options.computerOnline === false) return { pill: "Queued", tone: "neutral", line: `${run.computerName} is offline`, actions: ["wake", "stop"] };
      const q = run.queue;
      return { pill: "Waiting for a browser", tone: "neutral", line: q ? `${q.busyWindows} of ${q.totalWindows} windows busy on ${run.computerName}` : null, actions: ["stop"] };
    }
    case "browsing":
      return { pill: "Browsing", tone: "working", line: run.lastStep, actions: ["watch", "take_control", "stop"] };
    case "waiting_approval":
      return { pill: "Needs your approval", tone: "needs-you", line: run.approval?.title ?? null, actions: ["review", "take_control", "stop"] };
    case "handoff": {
      const verification = run.approval?.riskClass !== "sign_in" && run.approval?.riskClass !== "credentials";
      return { pill: verification ? "Verification needed" : "Sign-in needed", tone: "needs-you", line: `Sign in on ${run.computerName}`, actions: ["take_control", "stop"] };
    }
    case "owner_control":
      return { pill: "You have control", tone: "info", line: "The agent waits until you hand back", actions: ["hand_back", "stop"] };
    case "done": {
      const time = duration(run);
      return { pill: "Done", tone: "done", line: `Done · ${run.stepCount} steps${time ? ` · ${time}` : ""}`, actions: ["open", "steps"] };
    }
    case "failed":
      return { pill: "Stopped", tone: "failed", line: run.reason, actions: ["retry", "steps"] };
    case "stopped":
      return { pill: "Stopped", tone: "neutral", line: run.reason ?? "Stopped by you", actions: ["steps"] };
    case "expired":
      return { pill: "Expired", tone: "neutral", line: run.reason ?? "Waited 5 min for you", actions: ["retry"] };
    default: {
      const never: never = state;
      return never;
    }
  }
}

/** The run the right panel follows: a pinned run, else the newest active one, else the newest. */
export function followedRun(runs: readonly BrowserRun[], pinned: string | null): BrowserRun | null {
  const byPin = pinned ? runs.find((run) => run.runId === pinned) : undefined;
  if (byPin) return byPin;
  const newest = [...runs].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return newest.find((run) => ACTIVE_BROWSER_RUN_STATES.includes(run.state)) ?? newest[0] ?? null;
}

export interface ComputerRunGroup { computerId: string; computerName: string; live: BrowserRun[]; queued: BrowserRun[] }

/** Runs grouped by computer, in first-seen order; the queue is listed apart (84.15). */
export function groupRunsByComputer(runs: readonly BrowserRun[]): ComputerRunGroup[] {
  const groups = new Map<string, ComputerRunGroup>();
  for (const run of runs) {
    const group = groups.get(run.computerId) ?? { computerId: run.computerId, computerName: run.computerName, live: [], queued: [] };
    (run.state === "queued" ? group.queued : group.live).push(run);
    groups.set(run.computerId, group);
  }
  return [...groups.values()];
}

/** Whether the live view should show input affordances (only while the owner has control). */
export function acceptsOwnerInput(run: BrowserRun): boolean {
  return run.state === "owner_control";
}
