import { describe, expect, it, vi } from "vitest";
import { createSharedBrowserBroker, SharedBrowserGateError, type SharedBrowserDriverResult } from "../../packages/gateway/src/shared-browser/broker.js";
import { BrowserRunAccessDenied, browserRunLedger, type SharedBrowserRunLedger } from "../../packages/gateway/src/shared-browser/run-ledger.js";
import { BrowserRunLifecycle } from "../../packages/gateway/src/browser-runs/run-lifecycle.js";
import { BrowserRunsStore } from "../../packages/gateway/src/browser-runs/store.js";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator.js";
import { CanonicalChatProviderRegistry } from "../../packages/gateway/src/chat/provider-adapter.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { ChatRewindRepository } from "../../packages/gateway/src/chat/rewind-repository.js";
import { browserRetryTarget, resolveBrowserRetryTurn } from "../../packages/ui/src/browser-runs/chat-run-retry.js";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { adapter, catalog, owner, principal } from "./chat-orchestrator-test-support.js";

/**
 * Section 84 (spec 2787 browser-use): the shared Chrome broker records each agent run in the owner's
 * browser-runs ledger, so runs appear in Chat cards, the Browser runs tab and the swarm tiles. The ledger
 * is best-effort: it never changes what the broker allows or how it hands control to the owner.
 */
const binding = { ownerId: "owner", chatId: "chat-1", runId: "run-1", harness: "pi" as const };

function setup(ledger: SharedBrowserRunLedger) {
  const driver = {
    execute: vi.fn(async (): Promise<SharedBrowserDriverResult> => ({ success: true, observationId: "obs-1", content: "Invoices" })),
    invalidateObservation: vi.fn(), detach: vi.fn(async () => {}),
  };
  const broker = createSharedBrowserBroker({ ownerId: "owner", driver, setHumanControl: async () => {}, runTtlMs: 60_000, drainTimeoutMs: 100, runLedger: ledger });
  const controller = new AbortController();
  const grant = broker.openRun(binding, controller.signal);
  return { broker, driver, controller, grant };
}

function fakeLedger(overrides: Partial<SharedBrowserRunLedger> = {}): SharedBrowserRunLedger {
  return {
    computerName: "Main computer",
    start: vi.fn(async () => "brun_1"),
    awaitBrowsing: vi.fn(async () => "browsing" as const),
    gate: vi.fn(async () => ({ kind: "allow" as const })),
    awaitDecision: vi.fn(async () => ({ kind: "pending" as const })),
    step: vi.fn(async () => {}),
    finish: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("never act unless the run holds a window (section 84 answers §1)", () => {
  it("does nothing on the page while the owner hasn't allowed the browser, and says so as retryable", async () => {
    const ledger = fakeLedger({ awaitBrowsing: vi.fn(async () => "pending" as const) });
    const s = setup(ledger);
    const error = await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SharedBrowserGateError);
    expect(error).toMatchObject({ gate: "queued", retryable: true, message: "Waiting for the owner to allow the browser on Main computer" });
    expect(s.driver.execute).not.toHaveBeenCalled();
    // A retry reuses the same run: start once, wait again.
    await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal).catch(() => {});
    expect(ledger.start).toHaveBeenCalledOnce();
    expect(ledger.awaitBrowsing).toHaveBeenCalledTimes(2);
    await s.grant.close(); await s.broker.close();
  });

  it("refuses for good when the owner said Not now or denied agents on this computer", async () => {
    for (const ledger of [
      fakeLedger({ awaitBrowsing: vi.fn(async () => "stopped" as const) }),
      fakeLedger({ start: vi.fn(async () => { throw new BrowserRunAccessDenied(); }) }),
    ]) {
      const s = setup(ledger);
      const error = await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal).catch((cause: unknown) => cause);
      expect(error).toMatchObject({ gate: "no_access", retryable: false, message: "Agents can't use the browser on Main computer. Change it in Settings › Browser." });
      expect(s.driver.execute).not.toHaveBeenCalled();
      await s.grant.close(); await s.broker.close();
    }
  });

  it("acts once the run is browsing", async () => {
    const ledger = fakeLedger();
    const s = setup(ledger);
    expect(await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal)).toMatchObject({ success: true });
    expect(ledger.awaitBrowsing).toHaveBeenCalledWith("brun_1", expect.any(AbortSignal));
    await s.grant.close(); await s.broker.close();
  });

  it("does not run the action when the ledger can't say whether the run may browse", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ledger = fakeLedger({ awaitBrowsing: vi.fn(async () => { throw new Error("db down"); }) });
    const s = setup(ledger);
    const error = await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ gate: "approval_unavailable", retryable: true });
    expect(s.driver.execute).not.toHaveBeenCalled();
    await s.grant.close(); await s.broker.close();
    warn.mockRestore();
  });
});

describe("shared browser run ledger (section 84)", () => {
  it("starts a run on the first action, records each step, and finishes on close", async () => {
    const ledger = fakeLedger();
    const s = setup(ledger);
    await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal);
    await s.broker.execute(binding, { action: "navigate", url: "https://example.com/recipes" }, s.controller.signal);
    await s.grant.close();

    expect(ledger.start).toHaveBeenCalledOnce();
    expect(ledger.start).toHaveBeenCalledWith(binding);
    // Ledger writes run after the actions, in order, off the action path.
    await vi.waitFor(() => expect(ledger.finish).toHaveBeenCalledWith("brun_1", { ok: true }));
    expect(vi.mocked(ledger.step).mock.calls.map(([id, action, outcome]) => [id, action.action, outcome.success])).toEqual([
      ["brun_1", "snapshot", true],
      ["brun_1", "navigate", true],
    ]);
    await s.broker.close();
  });

  it("records a failed step and keeps the broker's own handling", async () => {
    const ledger = fakeLedger();
    const s = setup(ledger);
    s.driver.execute.mockResolvedValueOnce({ success: false, content: "Not found" });
    // A plain failure hands control to the owner (existing broker behaviour).
    await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal);
    await vi.waitFor(() => expect(vi.mocked(ledger.step).mock.calls[0]?.[2]).toMatchObject({ success: false }));
    await s.grant.close();
    await s.broker.close();
  });

  it("keeps browsing when the ledger is unavailable or fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ledger = fakeLedger({ start: vi.fn(async () => { throw new Error("db down"); }) });
    const s = setup(ledger);
    expect(await s.broker.execute(binding, { action: "snapshot" }, s.controller.signal)).toMatchObject({ success: true });
    expect(ledger.step).not.toHaveBeenCalled();
    await s.grant.close();
    expect(ledger.finish).not.toHaveBeenCalled();
    await s.broker.close();
    warn.mockRestore();
  });
});

describe("browserRunLedger adapter", () => {
  it("opens a chat-agent run on the computer and never records typed text", async () => {
    const lifecycle = {
      startRun: vi.fn(async () => ({ runId: "brun_9", state: "browsing" })),
      appendStep: vi.fn(async () => ({})),
      finish: vi.fn(async () => ({})),
    };
    const ledger = browserRunLedger(async () => lifecycle as never, { id: "computer:main", name: "Main computer" });

    expect(await ledger.start(binding)).toBe("brun_9");
    expect(lifecycle.startRun).toHaveBeenCalledWith(expect.objectContaining({
      computerId: "computer:main", computerName: "Main computer", interactive: true,
      actor: { kind: "chat_agent", chatId: "chat-1", turnId: "run-1", harness: "pi" },
    }));
    await ledger.step("brun_9", { action: "type", ref: "e12", text: "hunter2" } as never, { success: true, durationMs: 40 });
    const [, step] = lifecycle.appendStep.mock.calls[0] as unknown as [string, { verb: string; targetLabel: string; state: string; durationMs: number }];
    expect(step).toMatchObject({ verb: "type", state: "done", durationMs: 40 });
    expect(JSON.stringify(lifecycle.appendStep.mock.calls)).not.toContain("hunter2");
    await ledger.finish("brun_9", { failed: "Stopped by the owner" });
    expect(lifecycle.finish).toHaveBeenCalledWith("brun_9", { failed: "Stopped by the owner" });
  });

  it("records a broker run in the real owner ledger, visible to the owner's run list", async () => {
    const { Kysely } = await import("kysely");
    const { KyselyPGlite } = await import("kysely-pglite");
    const { registerBrowserRunOperations } = await import("../../packages/gateway/src/browser-runs/operations.js");
    const pglite = await KyselyPGlite.create();
    const kysely = new Kysely<any>({ dialect: pglite.dialect });
    const registration = registerBrowserRunOperations({ kysely: () => kysely });
    try {
      const store = (await registration.store())!;
      await store.upsertComputer({ computerId: "computer:main", computerName: "Main computer", windowCap: 2 });
      // The owner allowed agents on this computer (otherwise the run waits in first use).
      await store.setAccess({ computerId: "computer:main", state: "allowed", mode: "risky", baseRevision: 0 });
      const ledger = browserRunLedger(() => registration.lifecycle(), { id: "computer:main", name: "Main computer" });

      const runId = await ledger.start(binding);
      expect(runId).toMatch(/\S/);
      await ledger.step(runId!, { action: "navigate", url: "https://example.com/recipes?q=secret" }, { success: true, durationMs: 120 });
      await ledger.step(runId!, { action: "type", observationId: "o1", ref: "e12", text: "hunter2" }, { success: true, durationMs: 40 });
      const rows = (await store.steps(runId!)).steps;
      expect(rows.map((row) => [row.verb, row.targetLabel, row.state])).toEqual([
        ["navigate", "example.com/recipes", "done"],
        ["type", "element e12", "done"],
      ]);
      expect(JSON.stringify(rows)).not.toContain("hunter2");
      expect(JSON.stringify(rows)).not.toContain("secret");
      await ledger.finish(runId!, { ok: true });
    } finally {
      await registration.close();
      await kysely.destroy();
    }
  }, 30_000);

  it("starts nothing without an owner database", async () => {
    const ledger = browserRunLedger(async () => null, { id: "computer:main", name: "Main computer" });
    expect(await ledger.start(binding)).toBeNull();
  });

  it("retries the originating turn from the persisted broker run using owned Chat detail", async () => {
    const engine = await createTestPGlite();
    const chatRepository = new ChatRepository(engine.dialect);
    const provider = vi.fn(adapter(async function* () {
      yield { type: "assistant.delta", delta: "Checked expenses" };
      yield { type: "run.completed", outcome: "completed" };
    }).start);
    const orchestrator = new CanonicalChatOrchestrator({
      repository: chatRepository,
      catalog: { getCatalog: async () => catalog() },
      adapters: new CanonicalChatProviderRegistry([adapter(provider)]),
    });
    const chatId = "chat_browser_retry";
    try {
      await chatRepository.bootstrap();
      await chatRepository.create(owner, { id: chatId, clientRequestId: "req_create_browser_retry", title: "Expenses" });
      const first = await orchestrator.admitTurn(principal, owner, chatId, {
        clientRequestId: "req_browser_first",
        baseRevision: 0,
        parts: [{ type: "text", text: "Check expenses" }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        interactionMode: "default",
        permissionMode: "supervised",
      });
      await orchestrator.drain();
      const store = new BrowserRunsStore(chatRepository.kysely);
      await store.bootstrap();
      const computer = { id: "computer:main", name: "Main computer" };
      await store.upsertComputer({ computerId: computer.id, computerName: computer.name, windowCap: 1 });
      await store.setAccess({ computerId: computer.id, state: "allowed", mode: "risky", baseRevision: 0 });
      const lifecycle = new BrowserRunLifecycle(chatRepository.kysely, store);
      const ledger = browserRunLedger(async () => lifecycle, computer);
      const ledgerId = await ledger.start({ ownerId: owner.ownerId, chatId, runId: first.run.id, harness: "codex" });
      expect(ledgerId).toBeTruthy();
      await ledger.finish(ledgerId!, { failed: "Page timed out" });
      const browserRun = await store.get(ledgerId!);
      expect(first.run.id).not.toBe(first.turn.id);
      expect(browserRun).toMatchObject({ state: "failed", actor: { turnId: first.run.id } });

      const detail = (await chatRepository.getDetailPage(owner, chatId, { limit: 20 }))!;
      await expect(orchestrator.retryTurn(principal, owner, chatId, first.run.id, {
        clientRequestId: "req_browser_wrong_identity",
        baseRevision: detail.record.chat.revision,
      })).rejects.toMatchObject({ name: "ZodError" });
      const turnId = resolveBrowserRetryTurn(browserRun, browserRetryTarget(detail));
      expect(turnId).toBe(first.turn.id);
      const retried = await orchestrator.retryTurn(principal, owner, chatId, turnId!, {
        clientRequestId: "req_browser_retry",
        baseRevision: detail.record.chat.revision,
      });
      expect(retried).toMatchObject({ admission: "accepted", turn: { id: first.turn.id }, run: { attempt: 2 } });
      await orchestrator.drain();
      expect(provider).toHaveBeenCalledTimes(2);
      const updated = (await chatRepository.getDetailPage(owner, chatId, { limit: 20 }))!;
      expect(updated.runs).toContainEqual(expect.objectContaining({ turnId, attempt: 2, status: "completed" }));
      expect(resolveBrowserRetryTurn(browserRun, browserRetryTarget(updated))).toBeUndefined();
      const turnOnly = { ...browserRun, actor: { kind: "chat_agent" as const, chatId, turnId: first.turn.id, harness: "codex" as const } };
      expect(resolveBrowserRetryTurn(turnOnly, browserRetryTarget(updated))).toBeUndefined();

      const currentLedgerId = (await ledger.start({ ownerId: owner.ownerId, chatId, runId: retried.run.id, harness: "codex" }))!;
      await ledger.finish(currentLedgerId, { failed: "Page timed out again" });
      const currentBrowserRun = await store.get(currentLedgerId);
      expect(resolveBrowserRetryTurn(currentBrowserRun, browserRetryTarget(updated))).toBe(first.turn.id);

      const later = await orchestrator.admitTurn(principal, owner, chatId, {
        clientRequestId: "req_browser_later",
        baseRevision: updated.record.chat.revision,
        parts: [{ type: "text", text: "Check invoices" }],
        selection: { instanceId: "codex_default", model: "gpt-5.6-sol" },
        interactionMode: "default",
        permissionMode: "supervised",
      });
      await orchestrator.drain();
      const latest = (await chatRepository.getDetailPage(owner, chatId, { limit: 20 }))!;
      expect(latest.turns.at(-1)?.id).toBe(later.turn.id);
      await new ChatRewindRepository(chatRepository).rewind(owner, chatId, {
        clientRequestId: "req_browser_rewind",
        baseRevision: latest.record.chat.revision,
        throughMessageId: updated.messages.at(-1)!.id,
      });
      const rewound = (await chatRepository.getDetailPage(owner, chatId, { limit: 20 }))!;
      expect(rewound.turns.at(-1)?.id).toBe(first.turn.id);
      expect(rewound.runs.at(-1)?.id).toBe(retried.run.id);
      await expect(orchestrator.retryTurn(principal, owner, chatId, first.turn.id, {
        clientRequestId: "req_browser_retry_after_rewind",
        baseRevision: rewound.record.chat.revision,
      })).rejects.toMatchObject({ status: 409 });
      expect(resolveBrowserRetryTurn(currentBrowserRun, browserRetryTarget(rewound))).toBeUndefined();
    } finally {
      await orchestrator.close();
      await chatRepository.kysely.destroy();
    }
  }, 30_000);
});
