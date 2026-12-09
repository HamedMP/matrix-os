import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createSharedBrowserBroker, SharedBrowserGateError, type SharedBrowserDriverResult } from "../../packages/gateway/src/shared-browser/broker.js";
import type { SharedBrowserRunLedger } from "../../packages/gateway/src/shared-browser/run-ledger.js";

/**
 * Section 84 answers §3: each effectful action passes the run's risky-step gate before it reaches the page.
 * allow → runs once; denied → skipped; wait → a bounded wait for the owner, whose answer maps to a typed,
 * agent-facing result. Reads are not gated. With an allow, the Chat approval check gets the gate's decision.
 */
const binding = { ownerId: "owner", chatId: "chat-1", runId: "run-1", harness: "codex" as const };
const click = { action: "click", observationId: "obs-1", ref: "r1" } as const;
const digest = createHash("sha256").update(`matrix-browser-action:v1\0${JSON.stringify(click)}`).digest("hex");
const PAY_FACTS = { tag: "button", inputType: null, autocomplete: [], label: "pay $412.30", isSubmit: true, isLink: false, hasDownload: false, isFileInput: false,
  form: { hasPassword: false, hasCardField: true, hasCompose: false, text: "total $412.30 pay $412.30" } };

function setup(ledger: Partial<SharedBrowserRunLedger>, authorizeAction?: (request: { gateDecision?: unknown }) => Promise<void>) {
  const driver = {
    execute: vi.fn(async (): Promise<SharedBrowserDriverResult> => ({ success: true, observationId: "obs-2", content: "ok" })),
    invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
    describeTarget: vi.fn(async () => ({ facts: PAY_FACTS, origin: "united.com", page: "Checkout" })),
  };
  const full: SharedBrowserRunLedger = {
    computerName: "Main computer", start: vi.fn(async () => "brun_1"), awaitBrowsing: vi.fn(async () => "browsing" as const),
    gate: vi.fn(async () => ({ kind: "allow" as const })), awaitDecision: vi.fn(async () => ({ kind: "pending" as const })),
    step: vi.fn(async () => {}), finish: vi.fn(async () => {}), ...ledger,
  };
  const broker = createSharedBrowserBroker({ ownerId: "owner", driver, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100, runLedger: full,
    ...(authorizeAction ? { authorizeAction: authorizeAction as never } : {}) });
  const controller = new AbortController();
  const grant = broker.openRun(binding, controller.signal, authorizeAction ? { mode: "supervised", authorizeAction: authorizeAction as never } : undefined);
  // The broker requires a fresh observation before a click; take one first.
  return { broker, driver, ledger: full, controller, grant, observe: () => broker.execute(binding, { action: "snapshot" }, controller.signal) };
}

async function done(s: ReturnType<typeof setup>) { await s.grant.close(); await s.broker.close(); }

describe("section 84 risky-step gate in the broker", () => {
  it("classifies from the page, gates with the exact action digest, and runs an allowed action once", async () => {
    const s = setup({});
    await s.observe();
    await s.broker.execute(binding, click, s.controller.signal);
    expect(s.ledger.gate).toHaveBeenCalledWith("brun_1", expect.objectContaining({
      riskClass: "purchase", actionDigest: digest, origin: "united.com", page: "Checkout", amountMinor: 41230, currency: "USD",
      title: "codex wants to pay $412.30", lastStep: "Pay $412.30 · united.com", why: null,
    }));
    expect(s.driver.execute.mock.calls.filter(([input]) => (input as { action: string }).action === "click")).toHaveLength(1);
    await done(s);
  });

  it("does not gate reads", async () => {
    const s = setup({});
    await s.observe();
    expect(s.ledger.gate).not.toHaveBeenCalled();
    await done(s);
  });

  it.each([
    ["denied at the gate", { gate: vi.fn(async () => ({ kind: "denied" as const })) }, "skipped", false, "The owner skipped this step"],
    ["denied while waiting", { gate: vi.fn(async () => ({ kind: "wait" as const, approvalId: "apr_1" })), awaitDecision: vi.fn(async () => ({ kind: "denied" as const })) }, "skipped", false, "The owner skipped this step"],
    ["owner took control", { gate: vi.fn(async () => ({ kind: "wait" as const, approvalId: "apr_1" })), awaitDecision: vi.fn(async () => ({ kind: "owner_control" as const })) }, "owner_control", true, "The owner has control"],
    ["owner did it and handed back", { gate: vi.fn(async () => ({ kind: "wait" as const, approvalId: "apr_1" })), awaitDecision: vi.fn(async () => ({ kind: "handed_back" as const })) }, "handed_back", true, "The owner finished this step; take a new snapshot"],
    ["run stopped", { gate: vi.fn(async () => ({ kind: "wait" as const, approvalId: "apr_1" })), awaitDecision: vi.fn(async () => ({ kind: "stopped" as const })) }, "stopped", false, "The owner stopped this run"],
    ["no answer yet", { gate: vi.fn(async () => ({ kind: "wait" as const, approvalId: "apr_1" })), awaitDecision: vi.fn(async () => ({ kind: "pending" as const })) }, "waiting_approval", true, "Waiting for the owner's approval"],
    ["the gate failed", { gate: vi.fn(async () => { throw new Error("db down"); }) }, "approval_unavailable", true, "Browser approvals are unavailable right now. Try this step again."],
  ] as const)("%s → never touches the page", async (_name, ledger, gate, retryable, message) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = setup(ledger as Partial<SharedBrowserRunLedger>);
    await s.observe();
    const error = await s.broker.execute(binding, click, s.controller.signal).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SharedBrowserGateError);
    expect(error).toMatchObject({ gate, retryable, message });
    expect(s.driver.execute.mock.calls.filter(([input]) => (input as { action: string }).action === "click")).toHaveLength(0);
    await done(s);
    warn.mockRestore();
  });

  it("runs after the owner approves while it waits, and hands the decision to the Chat check (one prompt)", async () => {
    const authorize = vi.fn(async () => {});
    const s = setup({
      gate: vi.fn(async () => ({ kind: "wait" as const, approvalId: "apr_0b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6" })),
      awaitDecision: vi.fn(async () => ({ kind: "allow" as const })),
    }, authorize);
    await s.observe();
    await s.broker.execute(binding, click, s.controller.signal);
    expect(authorize).toHaveBeenLastCalledWith(expect.objectContaining({
      gateDecision: { verdict: "allow", actionDigest: digest, approvalId: "apr_0b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6" },
    }));
    expect(s.driver.execute.mock.calls.filter(([input]) => (input as { action: string }).action === "click")).toHaveLength(1);
    await done(s);
  });

  it("records the step's risk class in the ledger", async () => {
    const s = setup({});
    await s.observe();
    await s.broker.execute(binding, click, s.controller.signal);
    await vi.waitFor(() => expect(s.ledger.step).toHaveBeenCalledWith("brun_1", click, expect.objectContaining({ riskClass: "purchase" })));
    await done(s);
  });
});
