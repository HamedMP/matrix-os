import { describe, expect, it, vi } from "vitest";
import { createSharedBrowserBroker, SharedBrowserGateError, type SharedBrowserDriverResult } from "../../packages/gateway/src/shared-browser/broker.js";
import { browserRunLedger, type SharedBrowserRunLedger } from "../../packages/gateway/src/shared-browser/run-ledger.js";

/**
 * Section 84 answers §3, end to end through the real owner ledger (PGlite): a purchase click waits for the
 * owner, runs exactly once after Allow once, and the same click later asks again instead of reusing it.
 */
const binding = { ownerId: "owner", chatId: "chat-1", runId: "run-1", harness: "pi" as const };
const click = { action: "click", observationId: "obs-1", ref: "r1" } as const;
const PAY_FACTS = { tag: "button", inputType: null, autocomplete: [], label: "pay $412.30", isSubmit: true, isLink: false, hasDownload: false, isFileInput: false,
  form: { hasPassword: false, hasCardField: true, hasCompose: false, text: "total $412.30 pay $412.30" } };

describe("risky-step gate through the real owner ledger", () => {
  it("waits for the owner, runs once after Allow once, and asks again for the next identical click", async () => {
    const { Kysely } = await import("kysely");
    const { KyselyPGlite } = await import("kysely-pglite");
    const { registerBrowserRunOperations } = await import("../../packages/gateway/src/browser-runs/operations.js");
    const pglite = await KyselyPGlite.create();
    const kysely = new Kysely<any>({ dialect: pglite.dialect });
    const registration = registerBrowserRunOperations({ kysely: () => kysely });
    try {
      const store = (await registration.store())!;
      await store.upsertComputer({ computerId: "computer:main", computerName: "Main computer", windowCap: 2 });
      await store.setAccess({ computerId: "computer:main", state: "allowed", mode: "risky", baseRevision: 0 });
      const real = browserRunLedger(() => registration.lifecycle(), { id: "computer:main", name: "Main computer" });
      let ledgerRunId: string | null = null;
      const ledger: SharedBrowserRunLedger = { ...real, async start(b) { ledgerRunId = await real.start(b); return ledgerRunId; } };
      const driver = {
        execute: vi.fn(async (): Promise<SharedBrowserDriverResult> => ({ success: true, observationId: "obs-1", content: "ok" })),
        invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
        describeTarget: vi.fn(async () => ({ facts: PAY_FACTS, origin: "united.com", page: "Checkout" })),
      };
      const broker = createSharedBrowserBroker({ ownerId: "owner", driver, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100, runLedger: ledger });
      const controller = new AbortController();
      const grant = broker.openRun(binding, controller.signal);
      const clicks = () => driver.execute.mock.calls.filter(([input]) => (input as { action: string }).action === "click").length;

      await broker.execute(binding, { action: "snapshot" }, controller.signal);
      const first = broker.execute(binding, click, controller.signal);
      // The owner sees the purchase card and answers Allow once.
      const approval = await vi.waitFor(async () => {
        const run = await store.get(ledgerRunId!);
        expect(run.approval).toMatchObject({ riskClass: "purchase", origin: "united.com" });
        return run.approval!;
      }, { timeout: 10_000, interval: 100 });
      expect(clicks()).toBe(0);
      await store.decide(ledgerRunId!, approval.approvalId, "allow_once");
      await first;
      expect(clicks()).toBe(1);

      // The same click again is a new step: it asks, and does not reuse the spent answer.
      await broker.execute(binding, { action: "snapshot" }, controller.signal);
      const again = broker.execute(binding, click, AbortSignal.timeout(1_500)).catch((error: unknown) => error);
      await vi.waitFor(async () => {
        const run = await store.get(ledgerRunId!);
        expect(run.approval?.approvalId).toBeDefined();
        expect(run.approval?.approvalId).not.toBe(approval.approvalId);
      }, { timeout: 10_000, interval: 100 });
      expect(await again).toBeInstanceOf(SharedBrowserGateError);
      expect(clicks()).toBe(1);

      await grant.close();
      await broker.close();
    } finally {
      await registration.close();
      await kysely.destroy();
    }
  }, 60_000);
});
