import type { BrowserAgentAccess, BrowserPreapprovalGroup, BrowserRun, BrowserRunStep } from "@matrix-os/contracts/browser-runs";

/**
 * DESIGN FIXTURE (`?fixture=figma`, dev builds only): one run per Figma 84 frame, real-shaped, so
 * captures can be compared with the frames. Live sessions never read this file.
 */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

export function fixtureRuns(): Array<{ run: BrowserRun; slot: string }> {
  const base = { windowId: "w1", url: null, lastStep: null, queue: null, approval: null, reason: null, result: null, revision: 1, endedAt: null, controlSince: null };
  const primary = { computerId: "computer:primary", computerName: "Main computer" };
  const build = { computerId: "computer:build-server", computerName: "build-server" };
  const holds = new Date(Date.now() + 5 * 60_000).toISOString();
  const runs: Array<{ run: BrowserRun; slot: string }> = [
    { slot: "primary", run: { ...base, ...primary, runId: "run-recipes", actor: { kind: "swarm_child", nodeId: "ux-pass", parentNodeId: "fix-ci" }, actorLabel: "ux-pass · codex",
      state: "browsing", phase: "agent", title: "Recipes", url: "http://localhost:5173/recipes?q=orzo", lastStep: "click Lemon orzo", stepCount: 4, startedAt: ago(1) } },
    { slot: "primary", run: { ...base, ...primary, runId: "run-flights", actor: { kind: "chat_agent", chatId: "chat-flights", turnId: "turn-1", harness: "codex" }, actorLabel: "codex",
      state: "browsing", phase: "agent", title: "Browsing united.com", url: "https://united.com/en/us/fsr/choose-flights", lastStep: "Step 6 · click “Select” on United 1528", stepCount: 6, startedAt: ago(1.2) } },
    { slot: "primary", run: { ...base, ...primary, runId: "run-booking", actor: { kind: "chat_agent", chatId: "chat-booking", turnId: "turn-2", harness: "codex" }, actorLabel: "codex",
      state: "waiting_approval", phase: "paused", title: "Browsing united.com", url: "https://united.com/en/us/book/traveler-info", lastStep: "Submit booking form · united.com", stepCount: 11, startedAt: ago(2),
      approval: {
        approvalId: "apr-submit", riskClass: "submit", title: "codex wants to submit a form", why: "sends the filled booking form.", origin: "united.com", page: "Booking details", expiresAt: holds,
        fields: [{ label: "Passenger", value: "Hamed M.", mono: true }, { label: "Email", value: null }, { label: "Seat", value: "14C", mono: true }],
      } } },
    { slot: "primary", run: { ...base, ...primary, runId: "run-seats", actor: { kind: "chat_agent", chatId: "chat-flights", turnId: "turn-1", harness: "codex" }, actorLabel: "codex",
      state: "owner_control", phase: "human", title: "Seats · United", url: "https://united.com/en/us/book/seats", lastStep: "Open Seats", stepCount: 4, startedAt: ago(3), controlSince: ago(2) } },
    { slot: "primary", run: { ...base, ...primary, runId: "run-done", actor: { kind: "chat_agent", chatId: "chat-done", turnId: "turn-5", harness: "codex" }, actorLabel: "codex",
      state: "done", phase: "idle", title: "Browsed united.com", url: "https://united.com/en/us/hold/HX42QZ", stepCount: 14, startedAt: ago(30), endedAt: new Date(Date.parse(ago(30)) + 130_000).toISOString(),
      result: {
        summary: "Held United 1528 · $412.30 · until Dec 9, 11:59 pm", url: "https://united.com/en/us/hold/HX42QZ", headline: "Fare held · United 1528 · until Dec 9, 11:59 pm",
        detail: "Confirmation HX42QZ · $412.30 due at booking", atStep: 14, touched: [{ origin: "united.com", did: "submitted 1 form" }],
      } } },
    { slot: "primary", run: { ...base, ...build, runId: "run-failed", actor: { kind: "chat_agent", chatId: "chat-expenses", turnId: "turn-6", harness: "opencode" }, actorLabel: "opencode",
      state: "failed", phase: "idle", title: "Browsed concur.com", url: "https://concur.com/expense/report/new", stepCount: 9, reason: "Timed out (3 tries) · form not submitted", startedAt: ago(6), endedAt: ago(5) } },
    { slot: "primary", run: { ...base, ...build, runId: "run-queued", actor: { kind: "chat_agent", chatId: "chat-expenses", turnId: "turn-6", harness: "opencode" }, actorLabel: "opencode", windowId: null,
      state: "queued", phase: "idle", title: "Waiting to browse vercel.com", stepCount: 0, queue: { position: 1, busyWindows: 2, totalWindows: 2 }, startedAt: ago(5) } },
    { slot: "primary", run: { ...base, ...primary, runId: "run-first", actor: { kind: "chat_agent", chatId: "chat-compare", turnId: "turn-7", harness: "pi" }, actorLabel: "pi", windowId: null,
      state: "first_use", phase: "idle", title: "Compare plans", stepCount: 0, startedAt: ago(7) } },
  ];
  return runs;
}

type Row = [verb: string, target: string, state: BrowserRunStep["state"], ms: number | null];
const STEPS: Record<string, Row[]> = {
  "run-recipes": [["open", "localhost:5173/recipes", "done", 900], ["click", "Saved", "done", 120], ["fill", "search: “orzo”", "done", 40], ["click", "Lemon orzo", "running", null]],
  "run-flights": [["Opened", "united.com", "done", 900], ["Type", "“SFO” → From", "done", 200], ["Type", "“JFK” → To", "done", 200], ["Click", "“Find flights”", "done", 1400], ["Click", "Filter · Nonstop", "done", 600], ["Click", "“Select” · United 1528", "running", null]],
  "run-booking": [["Click", "“Select” · United 1528", "done", 1100], ["Type", "“Hamed” → First name", "done", 200], ["Type", "into Email · hidden", "hidden", null], ["Select", "Seat 14C", "done", 800], ["Submit", "booking form · waiting for you", "needs_you", null]],
  "run-seats": [["Click", "“Select” · United 1528", "done", 1100], ["Type", "“Hamed” → First name", "done", 200], ["Type", "into Email · hidden", "hidden", null], ["Open", "Seats", "done", 900]],
  "run-done": [["Click", "“Find flights”", "done", 1400], ["Click", "Filter · Nonstop", "done", 600], ["Read", "3 results under $450", "done", 300], ["Click", "“Hold fare” · United 1528", "done", 1000]],
  "run-failed": [["Open", "concur.com/expense/report/new", "failed", null]],
};

export function fixtureSteps(runId: string): BrowserRunStep[] {
  return (STEPS[runId] ?? []).map(([verb, targetLabel, state, durationMs], index) => ({
    runId, seq: index + 1, verb, targetLabel, state, riskClass: null, decisionRef: null, thumbRef: null, durationMs, at: ago(1),
  }));
}

export function fixtureAccess(): BrowserAgentAccess[] {
  const row = { mode: "risky" as const, revision: 0, signedInSites: [] as string[] };
  return [
    { ...row, computerId: "computer:primary", computerName: "Main computer", computerKind: "Starter", state: "allowed", windowsInUse: 2, windowCap: 2, queued: 1, online: true },
    { ...row, computerId: "computer:build-server", computerName: "build-server", computerKind: "Builder", state: "allowed", windowsInUse: 1, windowCap: 4, online: true },
    { ...row, computerId: "computer:acme-ledger", computerName: "acme-ledger", computerKind: "Ledger's own computer", state: "allowed", windowsInUse: 0, windowCap: 2, online: true },
    { ...row, computerId: "computer:old-laptop", computerName: "old-laptop", computerKind: "Your machine (8 GB)", state: "denied", windowsInUse: 0, windowCap: 1, online: false },
  ];
}

export function fixturePreapprovals(): BrowserPreapprovalGroup[] {
  const at = ago(60 * 24);
  const item = (id: string, rabbitId: string, routineId: string, origin: string, actionClass: "submit" | "download") => ({ id, rabbitId, routineId, routineRevision: 1, origin, actionClass, createdAt: at, revokedAt: null });
  return [
    { rabbitId: "pixel", routineId: "weekly-lighthouse", rabbitName: "Pixel", routineName: "Weekly Lighthouse", items: [item("pre-1", "pixel", "weekly-lighthouse", "web.dev", "submit"), item("pre-2", "pixel", "weekly-lighthouse", "vercel.com", "download")] },
    { rabbitId: "ledger", routineId: "monthly-expenses", rabbitName: "Ledger", routineName: "Monthly expenses", items: [item("pre-3", "ledger", "monthly-expenses", "concur.com", "submit"), item("pre-4", "ledger", "monthly-expenses", "concur.com", "download")] },
  ];
}
