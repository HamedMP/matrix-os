import type { BrowserAgentAccess, BrowserPreapprovalGroup, BrowserRun, BrowserRunStep } from "@matrix-os/contracts/browser-runs";
import { minutesAgo } from "../studio-section/fixture.js";

/** Fixture runs, one per Figma 84 frame, so every surface shows the frame's state with real-shaped data. */
export function seedRuns(now: () => Date): BrowserRun[] {
  const base = { windowId: "w1", url: null, lastStep: null, queue: null, approval: null, reason: null, result: null, revision: 1, endedAt: null };
  const primary = { computerId: "computer:primary", computerName: "Main computer" };
  const build = { computerId: "computer:build-server", computerName: "build-server" };
  const holds = new Date(now().getTime() + 5 * 60_000).toISOString();
  return [
    { // 84.1 · an agent browses
      ...base, ...primary, runId: "run-flights", actor: { kind: "chat_agent", chatId: "chat-flights", turnId: "turn-1", harness: "codex" }, actorLabel: "codex",
      state: "browsing", phase: "agent", title: "Browsing united.com", url: "https://united.com/en/us/fsr/choose-flights",
      lastStep: "Step 6 · click “Select” on United 1528", stepCount: 6, startedAt: minutesAgo(now, 1),
    },
    { // 84.2 · submit a form asks first
      ...base, ...primary, runId: "run-booking", actor: { kind: "chat_agent", chatId: "chat-booking", turnId: "turn-2", harness: "codex" }, actorLabel: "codex",
      state: "waiting_approval", phase: "paused", title: "Browsing united.com", url: "https://united.com/en/us/book/traveler-info",
      lastStep: "Submit booking form · united.com", stepCount: 11, startedAt: minutesAgo(now, 2),
      approval: {
        approvalId: "apr-submit", riskClass: "submit", title: "codex wants to submit a form", why: "sends the filled booking form.", origin: "united.com",
        page: "Booking details", expiresAt: holds,
        fields: [{ label: "Passenger", value: "Hamed M.", mono: true }, { label: "Email", value: null }, { label: "Seat", value: "14C", mono: true }],
      },
    },
    { // 84.3 · purchase asks once, with the amount
      ...base, ...primary, runId: "run-pay", actor: { kind: "matrix_rabbit", rabbitId: "the-rabbit", chatId: "chat-book-nyc", turnId: "turn-3" }, actorLabel: "the rabbit",
      state: "waiting_approval", phase: "paused", title: "Browsing united.com", url: "https://united.com/en/us/book/checkout",
      lastStep: "Pay $412.30 · United Airlines", stepCount: 15, startedAt: minutesAgo(now, 3),
      approval: {
        approvalId: "apr-pay", riskClass: "purchase", title: "Pay $412.30 · 1 ticket", why: "cheapest nonstop under $450.", origin: "united.com",
        page: "Checkout", amountMinor: 41230, currency: "USD", expiresAt: holds,
        fields: [{ label: "Amount", value: "$412.30 USD", mono: true }, { label: "Card", value: "Saved on site · hidden" }, { label: "Merchant", value: "United Airlines", mono: true }],
      },
    },
    { // 84.5 · 2FA hands to the owner
      ...base, ...build, runId: "run-2fa", actor: { kind: "chat_agent", chatId: "chat-repo-audit", turnId: "turn-4", harness: "claude" }, actorLabel: "claude",
      state: "handoff", phase: "paused", title: "Browsing github.com", url: "https://github.com/sessions/two-factor",
      lastStep: "2FA required · hidden from agent", stepCount: 7, startedAt: minutesAgo(now, 4),
      approval: { approvalId: "apr-2fa", riskClass: "credentials", title: "Enter 2FA code", why: null, origin: "github.com", page: "Two-factor authentication", expiresAt: holds },
    },
    { // 84.6 · finished with a result
      ...base, ...primary, runId: "run-done", actor: { kind: "chat_agent", chatId: "chat-done", turnId: "turn-5", harness: "codex" }, actorLabel: "codex",
      state: "done", phase: "idle", title: "Browsed united.com", url: "https://united.com/en/us/hold/HX42QZ", stepCount: 14,
      result: {
        summary: "Held United 1528 · $412.30 · until Dec 9, 11:59 pm", url: "https://united.com/en/us/hold/HX42QZ",
        headline: "Fare held · United 1528 · until Dec 9, 11:59 pm", detail: "Confirmation HX42QZ · $412.30 due at booking", atStep: 14,
        touched: [{ origin: "united.com", did: "submitted 1 form" }],
      },
      startedAt: minutesAgo(now, 30), endedAt: new Date(Date.parse(minutesAgo(now, 30)) + 130_000).toISOString(),
    },
    { // 84.7 · failed
      ...base, ...build, runId: "run-failed", actor: { kind: "chat_agent", chatId: "chat-expenses", turnId: "turn-6", harness: "opencode" }, actorLabel: "opencode",
      state: "failed", phase: "idle", title: "Browsed concur.com", url: "https://concur.com/expense/report/new", stepCount: 9,
      reason: "Timed out (3 tries) · form not submitted", startedAt: minutesAgo(now, 6), endedAt: minutesAgo(now, 5),
    },
    { // 84.7 · queued
      ...base, ...build, runId: "run-queued", actor: { kind: "chat_agent", chatId: "chat-expenses", turnId: "turn-6", harness: "opencode" }, actorLabel: "opencode", windowId: null,
      state: "queued", phase: "idle", title: "Waiting to browse vercel.com", stepCount: 0,
      queue: { position: 1, busyWindows: 2, totalWindows: 2 }, startedAt: minutesAgo(now, 5),
    },
    { // 84.8 · first browser task on a computer
      ...base, ...primary, runId: "run-first", actor: { kind: "chat_agent", chatId: "chat-compare", turnId: "turn-7", harness: "pi" }, actorLabel: "pi", windowId: null,
      state: "first_use", phase: "idle", title: "Compare plans", stepCount: 0, startedAt: minutesAgo(now, 7),
    },
  ];
}

type StepRow = [verb: string, target: string, state: BrowserRunStep["state"], ms: number | null];

const STEP_ROWS: Record<string, StepRow[]> = {
  "run-flights": [
    ["Opened", "united.com", "done", 900], ["Type", "“SFO” → From", "done", 200], ["Type", "“JFK” → To", "done", 200],
    ["Click", "“Find flights”", "done", 1400], ["Click", "Filter · Nonstop", "done", 600], ["Click", "“Select” · United 1528", "running", null],
  ],
  "run-booking": [
    ["Click", "“Select” · United 1528", "done", 1100], ["Type", "“Hamed” → First name", "done", 200], ["Type", "into Email · hidden", "hidden", null],
    ["Select", "Seat 14C", "done", 800], ["Submit", "booking form · waiting for you", "needs_you", null],
  ],
  "run-pay": [["Open", "Checkout", "done", 900], ["Click", "“Continue to payment”", "done", 1200], ["Pay", "$412.30 · waiting for you", "needs_you", null]],
  "run-2fa": [
    ["Open", "github.com/finnaai/matrix-os/settings", "done", 800], ["Click", "“Sign in”", "done", 500],
    ["Page", "sign-in · hidden: sensitive page", "hidden", null], ["Hand-off", "2FA code · waiting for you", "needs_you", null],
  ],
  "run-done": [
    ["Click", "“Find flights”", "done", 1400], ["Click", "Filter · Nonstop", "done", 600], ["Read", "3 results under $450", "done", 300],
    ["Click", "“Hold fare” · United 1528", "done", 1000],
  ],
  "run-failed": [["Open", "concur.com/expense/report/new", "failed", null]],
};

const FIRST_SEQ: Record<string, number> = { "run-booking": 7, "run-pay": 13, "run-2fa": 4, "run-done": 11, "run-failed": 9 };

export function seedSteps(now: () => Date): BrowserRunStep[] {
  return Object.entries(STEP_ROWS).flatMap(([runId, rows]) => rows.map(([verb, targetLabel, state, durationMs], index) => ({
    runId, seq: (FIRST_SEQ[runId] ?? 1) + index, verb, targetLabel, state, riskClass: null, decisionRef: null, thumbRef: null, durationMs, at: minutesAgo(now, 1),
  })));
}

export function seedAccess(): BrowserAgentAccess[] {
  const row = { mode: "risky" as const, revision: 0, signedInSites: [] as string[] };
  return [
    { ...row, computerId: "computer:primary", computerName: "Main computer", computerKind: "Starter", state: "allowed", windowsInUse: 2, windowCap: 2, queued: 1, online: true, signedInSites: ["united.com"] },
    { ...row, computerId: "computer:build-server", computerName: "build-server", computerKind: "Builder", state: "allowed", windowsInUse: 1, windowCap: 4, online: true, signedInSites: ["github.com", "concur.com"] },
    { ...row, computerId: "computer:acme-ledger", computerName: "acme-ledger", computerKind: "Ledger's own computer", state: "allowed", windowsInUse: 0, windowCap: 2, online: true },
    { ...row, computerId: "computer:old-laptop", computerName: "old-laptop", computerKind: "Your machine (8 GB)", state: "denied", windowsInUse: 0, windowCap: 1, online: false },
  ];
}

export function seedPreapprovals(now: () => Date): BrowserPreapprovalGroup[] {
  const at = minutesAgo(now, 60 * 24);
  const item = (id: string, rabbitId: string, routineId: string, origin: string, actionClass: "submit" | "download") => ({
    id, rabbitId, routineId, routineRevision: 1, origin, actionClass, createdAt: at, revokedAt: null,
  });
  return [
    { rabbitId: "pixel", routineId: "weekly-lighthouse", rabbitName: "Pixel", routineName: "Weekly Lighthouse",
      items: [item("pre-1", "pixel", "weekly-lighthouse", "web.dev", "submit"), item("pre-2", "pixel", "weekly-lighthouse", "vercel.com", "download")] },
    { rabbitId: "ledger", routineId: "monthly-expenses", rabbitName: "Ledger", routineName: "Monthly expenses",
      items: [item("pre-3", "ledger", "monthly-expenses", "concur.com", "submit"), item("pre-4", "ledger", "monthly-expenses", "concur.com", "download")] },
  ];
}
