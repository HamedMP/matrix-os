import type { BrowserAgentAccess, BrowserPreapprovalGroup, BrowserRun, BrowserRunStep, RoutineBrowserPreapproval } from "@matrix-os/contracts/browser-runs";
import { STUDIO_LOCAL_COMPUTER_ID, STUDIO_SLOT_PATTERN, studioComputerIdForSlot } from "@matrix-os/contracts/studio";
import type { ComputerRunGroup } from "./run-copy.js";

/** Strips the scheme for display: "united.com/en/us/fsr/choose-flights". */
export function displayUrl(url: string | null): string | null {
  return url ? url.replace(/^https?:\/\//, "").replace(/\/$/, "") : null;
}

/** One formatter per currency, created once (ISO codes only, so the cache stays small). */
const MAX_FORMATTERS = 16;
const formatters = new Map<string, Intl.NumberFormat>();

/** "$412.30" from minor units. */
export function formatMoney(amountMinor: number, currency: string): string {
  let formatter = formatters.get(currency);
  if (!formatter) {
    if (formatters.size >= MAX_FORMATTERS) formatters.delete(formatters.keys().next().value!);
    formatter = new Intl.NumberFormat("en-US", { style: "currency", currency });
    formatters.set(currency, formatter);
  }
  return formatter.format(amountMinor / 100);
}

/** "0.9s", "1.4s"; "now" while running; "—" when the step has no time (waiting, hidden). */
export function stepTime(step: Pick<BrowserRunStep, "state" | "durationMs">): string {
  if (step.state === "running") return "now";
  if (step.durationMs === null) return "—";
  return `${(Math.round(step.durationMs / 100) / 10).toFixed(1)}s`;
}

/** "codex clicks “Select”": the running step as a cursor label on the live page. */
export function cursorLabel(run: BrowserRun, steps: readonly BrowserRunStep[]): string | null {
  const running = [...steps].reverse().find((step) => step.state === "running");
  if (!running) return null;
  const target = running.targetLabel.split(" · ")[0];
  const verb = running.verb.toLowerCase();
  return `${run.actorLabel} ${/(ed|s)$/.test(verb) ? verb : `${verb}s`} ${target}`;
}

/**
 * Normalizes a computer filter id across Studio surfaces: raw runtime slots ("primary") map to
 * "computer:primary", while "all" / blank means unfiltered.
 */
export function normalizeBrowserComputerId(computerId: string | null | undefined): string | undefined {
  const trimmed = computerId?.trim();
  if (!trimmed || trimmed === "all") return undefined;
  if (trimmed === STUDIO_LOCAL_COMPUTER_ID || trimmed.startsWith("computer:") || trimmed.startsWith("ssh:")) {
    return trimmed;
  }
  if (trimmed.length <= 32 && STUDIO_SLOT_PATTERN.test(trimmed)) {
    return studioComputerIdForSlot(trimmed);
  }
  return trimmed;
}

/**
 * Display label for a computer's plan or hardware (Figma 84.15 & 84.16): replaces generic "cloud"
 * with the plan name matching its window cap (Free = 1, Starter = 2, Builder = 4+) while keeping
 * explicit plan or machine labels unchanged.
 */
export function computerKindLabel(row: Pick<BrowserAgentAccess, "computerKind" | "windowCap">): string | null {
  const raw = row.computerKind?.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower === "cloud") {
    if (row.windowCap >= 4) return "Builder";
    if (row.windowCap >= 2) return "Starter";
    return "Free";
  }
  if (lower === "this_mac") return "This Mac";
  return raw;
}

/** "2 of 2 browser windows · Starter" from the computer's agent access, else the live count. */
export function groupCapacityLine(group: ComputerRunGroup, access: BrowserAgentAccess | undefined): string {
  if (!access) return `${group.live.filter((run) => run.state !== "done").length} browsing`;
  const label = computerKindLabel(access);
  const kind = label ? ` · ${label}` : "";
  return `${access.windowsInUse} of ${access.windowCap} browser windows${kind}`;
}

/** "Starter · 2/2 windows · 1 queued", "Your machine (8 GB) · 1 window · offline". */
export function computerAccessLine(row: BrowserAgentAccess): string {
  const parts: string[] = [];
  const label = computerKindLabel(row);
  if (label) parts.push(label);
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
    const cap = item.actionClass === "purchase" && item.maxAmountMinor !== undefined && item.currency
      ? ` up to ${formatMoney(item.maxAmountMinor, item.currency)}` : "";
    return `${PREAPPROVAL_VERBS[item.actionClass]} ${item.origin}${cap}`;
  }).join(" · ");
}
