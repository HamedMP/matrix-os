import { z } from "zod/v4";

export function mobileBrowserRunControlPath(action: "takeControl" | "handBack" | "stop"): string {
  switch (action) {
    case "takeControl": return "/api/v1/browser.runs.takeControl";
    case "handBack": return "/api/v1/browser.runs.handBack";
    case "stop": return "/api/v1/browser.runs.stop";
  }
}

/**
 * M16 browser use on phones (M16.1 watch `3287:213395`, M16.2 approve a risky
 * step `3288:213497`, M16.3 take control `3287:213493`, M16.6 run finished
 * `3289:213777`), shared by Native and Web Mobile.
 *
 * swarm-stub: mirrors the browser-runs contracts (`browser.runs.*`, draft #4267),
 * read leniently. Replace with the producer's schemas when they land (D23).
 */
const Id = z.string().min(1).max(128);
const RISK_CLASSES = ["sign_in", "credentials", "purchase", "submit", "send", "download", "upload", "delete", "permission", "unknown"] as const;
type RiskClass = (typeof RISK_CLASSES)[number];

const Approval = z.object({
  approvalId: Id,
  riskClass: z.enum(RISK_CLASSES),
  title: z.string().max(160),
  why: z.string().max(500).nullable(),
  origin: z.string().max(253),
  amountMinor: z.number().int().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  expiresAt: z.string().max(40),
  page: z.string().max(80).optional(),
  fields: z.array(z.object({ label: z.string().max(40), value: z.string().max(120).nullable() })).max(8).optional(),
});

export const MobileBrowserRunSchema = z.object({
  runId: Id,
  computerId: z.string().min(1).max(128),
  computerName: z.string().max(64),
  actorLabel: z.string().max(64),
  windowId: Id.nullable(),
  state: z.enum(["first_use", "queued", "browsing", "waiting_approval", "handoff", "owner_control", "done", "failed", "stopped", "expired"]),
  phase: z.string().max(20),
  title: z.string().max(160),
  url: z.string().max(2048).nullable(),
  lastStep: z.string().max(200).nullable(),
  stepCount: z.number().int().min(0).max(500),
  queue: z.object({ position: z.number().int().positive(), busyWindows: z.number().int().nonnegative(), totalWindows: z.number().int().positive() }).nullable(),
  approval: Approval.nullable(),
  reason: z.string().max(200).nullable(),
  result: z.object({ summary: z.string().max(500), url: z.string().max(2048).nullable(), headline: z.string().max(160).optional(), detail: z.string().max(200).optional() }).nullable(),
  revision: z.number().int().nonnegative(),
  startedAt: z.string().max(40),
  endedAt: z.string().max(40).nullable(),
});
export type MobileBrowserRun = z.infer<typeof MobileBrowserRunSchema>;

const STATUS: Record<MobileBrowserRun["state"], string> = {
  first_use: "Setting up", queued: "Waiting for a window", browsing: "Browsing", waiting_approval: "Needs you", handoff: "Needs you",
  owner_control: "You're in control", done: "Done", failed: "Failed", stopped: "Stopped", expired: "Expired",
};
const ENDED = new Set<MobileBrowserRun["state"]>(["done", "failed", "stopped", "expired"]);

function money(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(minor / 100);
}

/** What a phone shows for a run: header, status, the risky step if any, the result, and which controls apply. */
export function browserRunView(run: MobileBrowserRun) {
  const ended = ENDED.has(run.state);
  return {
    title: run.title,
    subtitle: `${run.actorLabel} · ${run.computerName} · ${run.stepCount} ${run.stepCount === 1 ? "step" : "steps"}`,
    status: run.state === "queued" && run.queue ? `Waiting for a window · ${run.queue.busyWindows} of ${run.queue.totalWindows} busy` : STATUS[run.state],
    lastStep: run.lastStep,
    reason: ended && run.state !== "done" ? run.reason : null,
    approval: run.approval ? {
      approvalId: run.approval.approvalId,
      title: run.approval.title,
      where: [run.approval.page, run.approval.origin].filter(Boolean).join(" · "),
      amount: run.approval.amountMinor !== undefined && run.approval.currency ? money(run.approval.amountMinor, run.approval.currency) : null,
      why: run.approval.why,
      // A sensitive value never leaves the broker: the phone shows "hidden".
      fields: (run.approval.fields ?? []).map((field) => ({ label: field.label, value: field.value ?? "hidden" })),
    } : null,
    result: run.state === "done" && run.result ? { headline: run.result.headline ?? "Done", detail: run.result.detail ?? null, summary: run.result.summary } : null,
    canTakeControl: !ended && run.windowId !== null && run.state !== "owner_control" && run.state !== "queued",
    canHandBack: run.state === "owner_control",
    canStop: !ended,
  };
}

const NO_CHAT_GRANT = new Set<RiskClass>(["purchase", "delete", "unknown"]);

/** The decisions for a risky step. A chat-wide grant is never offered for a purchase, delete or unknown step. */
export function browserDecisionButtons(riskClass: RiskClass): { decision: "allow_once" | "allow_in_chat" | "not_now" | "cancel"; label: string }[] {
  return [
    { decision: "allow_once" as const, label: "Allow once" },
    ...(NO_CHAT_GRANT.has(riskClass) ? [] : [{ decision: "allow_in_chat" as const, label: "Allow in this chat" }]),
    { decision: "not_now" as const, label: "Not now" },
    { decision: "cancel" as const, label: "Stop the run" },
  ];
}

export const MobileBrowserRunsListSchema = z.object({ runs: z.array(MobileBrowserRunSchema).max(100), nextCursor: z.string().max(256).nullable() });

export const MobileBrowserRunStepsSchema = z.object({
  steps: z.array(z.object({
    seq: z.number().int().min(1).max(500),
    verb: z.string().max(32),
    targetLabel: z.string().max(200),
    state: z.enum(["done", "running", "needs_you", "failed", "hidden"]),
  })).max(100),
  nextCursor: z.string().max(256).nullable(),
});
export type MobileBrowserRunStep = z.infer<typeof MobileBrowserRunStepsSchema>["steps"][number];

/** "Opened united.com", with sensitive targets already "hidden" by the broker. */
export function browserStepText(step: MobileBrowserRunStep): string {
  return `${step.verb} ${step.targetLabel}`;
}

/** The runs list: ones that need you first, then running, then finished, newest first within each. */
export function sortBrowserRuns(runs: readonly MobileBrowserRun[]): MobileBrowserRun[] {
  const rank = (run: MobileBrowserRun) => (run.state === "waiting_approval" || run.state === "handoff" ? 0 : ENDED.has(run.state) ? 2 : 1);
  return [...runs].sort((a, b) => rank(a) - rank(b) || Date.parse(b.startedAt) - Date.parse(a.startedAt));
}
