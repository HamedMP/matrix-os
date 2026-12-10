// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderSettingsMutation,
  ProviderSettingsMutationResponse,
  ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import {
  ProviderSettingsController,
  createProviderSettingsSnapshotCache,
  ProviderSettingsTransportError,
  useProviderSettingsController,
  type ProviderSettingsTransport,
} from "../../packages/ui/src/agents-providers/provider-settings-controller";

const checkedAt = "2026-08-30T10:00:00.000Z";

describe("connection refresh snapshot handoff", () => {
  it("returns the validated refreshed snapshot from the same controller", async () => {
    const latest = snapshot(2);
    const getSnapshot = vi.fn().mockResolvedValue(latest);
    const controller = new ProviderSettingsController({ identityKey: "runtime_a", transport: { getSnapshot, mutate: vi.fn() } });
    expect(await controller.refreshForConnection()).toEqual(latest);
    expect(getSnapshot).toHaveBeenCalledWith(expect.any(AbortSignal), { refresh: true });
  });

  it("returns no candidate after runtime controller disposal", async () => {
    let release!: (value: ProviderSettingsSnapshot) => void;
    const getSnapshot = vi.fn(() => new Promise<ProviderSettingsSnapshot>((done) => { release = done; }));
    const controller = new ProviderSettingsController({ identityKey: "old_runtime", transport: { getSnapshot, mutate: vi.fn() } });
    const pending = controller.refreshForConnection();
    controller.dispose();
    release(snapshot(2));
    expect(await pending).toBeNull();
  });
});

it("paints saved routes during discovery and caches only the verified result", async () => {
  const complete = Promise.withResolvers<ProviderSettingsSnapshot>();
  const cache = createProviderSettingsSnapshotCache();
  const preview = { ...snapshot(1), access: { mode: "read_only", reason: "runtime_unavailable" }, supportedActions: [] } as const;
  const controller = new ProviderSettingsController({
    identityKey: "computer_a", snapshotCache: cache, progressiveDiscovery: true,
    transport: {
      getSnapshot: vi.fn(), mutate: vi.fn(),
      getProgressiveSnapshot: async (_signal, show) => {
        show({ ...preview, supportedActions: [] });
        return complete.promise;
      },
    },
  });
  const pending = controller.refresh({ refresh: false });
  await waitFor(() => expect(controller.getState().snapshot?.revision).toBe(1));
  expect(controller.getState().discoveryPending).toBe(true);
  expect(controller.getState().snapshotFromCache).toBe(false);
  expect(cache.get("computer_a")).toBeUndefined();
  complete.resolve(snapshot(2));
  await pending;
  expect(controller.getState().snapshotFromCache).toBe(false);
  expect(cache.get("computer_a")?.revision).toBe(2);
  expect(controller.getState().discoveryPending).toBe(false);
  controller.dispose();
});

function snapshot(revision: number, harnessIds = ["harness_one"]): ProviderSettingsSnapshot {
  return {
    contractVersion: 1,
    projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision },
    revision,
    refreshedAt: checkedAt,
    access: { mode: "writable" },
    supportedActions: ["update_harness", "set_harness_enabled", "start_login"],
    harnessCatalog: [
      { harness: "hermes", displayName: "Hermes", installState: "installed", available: true, runnable: true, setupAction: "none", safeReason: null },
      { harness: "openclaw", displayName: "OpenClaw", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
      { harness: "pi", displayName: "Pi", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
      { harness: "opencode", displayName: "OpenCode", installState: "missing", available: false, runnable: false, setupAction: "none", safeReason: "runtime_not_supported" },
    ],
    modelProviders: [{
      id: "anthropic",
      displayName: "Anthropic",
      models: [{ id: "anthropic/claude-sonnet-5", displayName: "Claude Sonnet 5", enabled: true }],
    }],
    accessSources: [{
      id: "source_matrix",
      kind: "matrix_gateway",
      fundingKind: "matrix_included",
      providerId: "anthropic",
      accountId: null,
      displayName: "Matrix AI",
      readiness: { state: "ready", checkedAt, staleAfter: null, action: "none", safeReason: null },
      eligibleModelIds: ["anthropic/claude-sonnet-5"],
      usage: {
        kind: "unavailable",
        authority: "unavailable",
        state: "unavailable",
        scope: "owner_entitlement",
        reason: "ledger_not_available",
        asOf: checkedAt,
      },
    }],
    accounts: [],
    harnesses: harnessIds.map((id, index) => ({
      id,
      harness: "hermes" as const,
      displayName: `Hermes ${index + 1}`,
      accentColor: "teal" as const,
      enabled: true,
      version: "1.0.0",
      installState: "installed" as const,
      authState: "authenticated" as const,
      loginMethods: ["terminal" as const],
      recommendedLoginMethod: "terminal" as const,
      connectivity: "online" as const,
      accountIds: [],
      selectedAccountId: null,
      accessSourceId: "source_matrix",
      route: {
        kind: "configurable" as const,
        providerId: "anthropic",
        modelId: "anthropic/claude-sonnet-5",
      },
      activeChatCount: 0,
    })),
    gatewayPolicy: {
      accessSourceId: "source_matrix",
      monthlyBudgetMicrousd: null,
      allowedModelIds: ["anthropic/claude-sonnet-5"],
      topUpEnabled: false,
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function transport(options: {
  getSnapshot?: ProviderSettingsTransport["getSnapshot"];
  mutate?: ProviderSettingsTransport["mutate"];
} = {}) {
  return {
    getSnapshot: vi.fn(options.getSnapshot ?? (async () => snapshot(1))),
    mutate: vi.fn(options.mutate ?? (async () => ({ kind: "snapshot", snapshot: snapshot(2) }))),
  } satisfies ProviderSettingsTransport;
}

afterEach(() => vi.restoreAllMocks());

describe("ProviderSettingsController", () => {
  it("notifies catalog consumers only after accepting explicit Settings changes", async () => {
    const onCatalogChanged = vi.fn();
    const gateway = transport();
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway, onCatalogChanged });
    await controller.refresh({ refresh: false });
    expect(onCatalogChanged).not.toHaveBeenCalled();
    await controller.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: false });
    expect(onCatalogChanged).toHaveBeenCalledTimes(1);
    expect(onCatalogChanged).toHaveBeenLastCalledWith(
      { type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: false },
      expect.objectContaining({ harnesses: expect.any(Array) }),
    );
    await controller.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: true });
    expect(onCatalogChanged).toHaveBeenCalledTimes(2);
    await controller.refresh();
    expect(onCatalogChanged).toHaveBeenCalledTimes(3);
  });

  it("does not invalidate catalogs after a failed mutation or failed explicit refresh", async () => {
    const onCatalogChanged = vi.fn();
    const gateway = transport({ mutate: async () => { throw new Error("unavailable"); } });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway, onCatalogChanged });
    await controller.refresh({ refresh: false });
    expect(await controller.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: false })).toBe(false);
    gateway.getSnapshot.mockRejectedValue(new Error("unavailable"));
    await controller.refresh();
    expect(onCatalogChanged).not.toHaveBeenCalled();
  });

  it("parses the initial snapshot and selects its first harness", async () => {
    const gateway = transport();
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });

    await controller.refresh();

    expect(controller.getState().snapshot?.revision).toBe(1);
    expect(controller.getState().selectedHarnessId).toBe("harness_one");
    expect(controller.getState().error).toBeNull();
  });

  it("adds the current revision and a crypto UUID, then exposes a parsed login attempt", async () => {
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue("11111111-1111-4111-8111-111111111111");
    const response: ProviderSettingsMutationResponse = {
      kind: "login_attempt",
      snapshot: {
        ...snapshot(2),
        harnesses: snapshot(2).harnesses.map((harness) => ({ ...harness, authState: "authenticating" })),
      },
      attempt: {
        id: "attempt_one",
        harnessInstanceId: "harness_one",
        accountId: null,
        method: "terminal",
        state: "pending",
        action: { kind: "open_terminal", terminalSessionId: "matrix-login" },
        expiresAt: "2026-08-30T10:10:00.000Z",
        safeFailure: null,
      },
    };
    const gateway = transport({ mutate: async () => response });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();

    const onLoginAction = vi.fn();
    await controller.mutate({
      type: "start_login",
      harnessInstanceId: "harness_one",
      accountId: null,
      method: "terminal",
    }, { onLoginAction });

    expect(gateway.mutate).toHaveBeenCalledWith({
      type: "start_login",
      harnessInstanceId: "harness_one",
      accountId: null,
      method: "terminal",
      expectedRevision: 1,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    }, expect.any(AbortSignal));
    expect(controller.getState().snapshot?.revision).toBe(2);
    expect(controller.getState().connectionAttempt?.id).toBe("attempt_one");
    expect(onLoginAction).toHaveBeenCalledExactlyOnceWith(response.attempt.action);
    await controller.refresh();
    expect(onLoginAction).toHaveBeenCalledTimes(1);
  });

  it("serializes mutations and reads the latest confirmed revision when each starts", async () => {
    const first = deferred<ProviderSettingsMutationResponse>();
    const requests: ProviderSettingsMutation[] = [];
    const gateway = transport({
      mutate: async (mutation) => {
        requests.push(mutation);
        if (requests.length === 1) return first.promise;
        return { kind: "snapshot", snapshot: snapshot(3) };
      },
    });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();

    const one = controller.mutate({ type: "update_harness", harnessInstanceId: "harness_one", displayName: "One" });
    const two = controller.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: false });
    await Promise.resolve();
    expect(gateway.mutate).toHaveBeenCalledTimes(1);

    first.resolve({ kind: "snapshot", snapshot: snapshot(2) });
    await Promise.all([one, two]);

    expect(requests).toHaveLength(2);
    expect(requests[0]?.expectedRevision).toBe(1);
    expect(requests[1]?.expectedRevision).toBe(2);
    expect(controller.getState().snapshot?.revision).toBe(3);
    expect(controller.getState().busy).toBe(false);
  });

  it.each(["failed", "expired", "mismatched", "disposed"])("never auto-opens a %s sign-in result", async (scenario) => {
    const response = deferred<unknown>();
    const gateway = transport({ mutate: () => response.promise });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();
    const onLoginAction = vi.fn();
    const saved = controller.mutate({ type: "start_login", harnessInstanceId: "harness_one", accountId: null, method: "terminal" }, { onLoginAction });
    await Promise.resolve();
    if (scenario === "disposed") controller.dispose();
    response.resolve({
      kind: "login_attempt",
      snapshot: { ...snapshot(2), harnesses: snapshot(2).harnesses.map((harness) => ({ ...harness, authState: "authenticating" })) },
      attempt: {
        id: "attempt_one", harnessInstanceId: scenario === "mismatched" ? "harness_other" : "harness_one",
        accountId: null, method: "terminal", state: scenario === "failed" ? "failed" : "pending",
        action: { kind: "open_terminal", terminalSessionId: "matrix-login" },
        expiresAt: scenario === "expired" ? checkedAt : "2026-08-30T10:10:00.000Z", safeFailure: null,
      },
    });
    await saved;
    expect(onLoginAction).not.toHaveBeenCalled();
  });

  it("keeps a confirmed login and safe recovery error if opening its action fails", async () => {
    const gateway = transport({ mutate: async () => ({
      kind: "login_attempt",
      snapshot: { ...snapshot(2), harnesses: snapshot(2).harnesses.map((harness) => ({ ...harness, authState: "authenticating" })) },
      attempt: {
        id: "attempt_one", harnessInstanceId: "harness_one", accountId: null, method: "terminal", state: "pending",
        action: { kind: "open_terminal", terminalSessionId: "matrix-login" }, expiresAt: "2026-08-30T10:10:00.000Z", safeFailure: null,
      },
    }) });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();
    await expect(controller.mutate({ type: "start_login", harnessInstanceId: "harness_one", accountId: null, method: "terminal" }, {
      onLoginAction: async () => { throw new Error("secret provider failure"); },
    })).resolves.toBe(true);
    expect(controller.getState().connectionAttempt?.id).toBe("attempt_one");
    expect(controller.getState().error).toBe("Sign-in started. Use Continue to open it again.");
  });

  it("keeps the last server-confirmed snapshot while a mutation is pending", async () => {
    const response = deferred<ProviderSettingsMutationResponse>();
    const gateway = transport({ mutate: async () => response.promise });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();

    const mutation = controller.mutate({
      type: "update_harness",
      harnessInstanceId: "harness_one",
      displayName: "Confirmed later",
    });
    await Promise.resolve();

    expect(controller.getState().snapshot?.revision).toBe(1);
    response.resolve({ kind: "snapshot", snapshot: snapshot(2) });
    await mutation;
    expect(controller.getState().snapshot?.revision).toBe(2);
  });

  it("keeps Hermes, its selected route and all rows after enable is rejected, then allows retry", async () => {
    const response = deferred<ProviderSettingsMutationResponse>();
    const initial = snapshot(1, ["harness_one", "harness_two"]);
    initial.harnesses[0]!.enabled = false;
    const gateway = transport({ getSnapshot: async () => initial, mutate: () => response.promise });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:preview", transport: gateway });
    await controller.refresh({ refresh: false });
    controller.selectHarness("harness_one");
    const pending = controller.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: true });
    await Promise.resolve();
    expect(controller.getState()).toMatchObject({ snapshot: initial, selectedHarnessId: "harness_one", busy: true });
    response.reject(new Error("private provider failure"));
    expect(await pending).toBe(false);
    expect(controller.getState()).toMatchObject({ snapshot: initial, selectedHarnessId: "harness_one", busy: false,
      error: "Changes were not saved. Refresh and try again." });
    const enabled = snapshot(2, ["harness_one", "harness_two"]);
    gateway.mutate.mockResolvedValue({ kind: "snapshot", snapshot: enabled });
    expect(await controller.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: true })).toBe(true);
    expect(controller.getState()).toMatchObject({ snapshot: enabled, selectedHarnessId: "harness_one", busy: false, error: null });
  });

  it("fails closed when the server does not advertise an action", async () => {
    const gateway = transport();
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();

    await controller.mutate({ type: "set_gateway_budget", monthlyBudgetMicrousd: 1_000_000 });

    expect(gateway.mutate).not.toHaveBeenCalled();
    expect(controller.getState().snapshot?.revision).toBe(1);
    expect(controller.getState().error).toBe("Changes were not saved. Refresh and try again.");
  });

  it("does not let an older refresh overwrite a later mutation response", async () => {
    const onCatalogChanged = vi.fn();
    const staleRefresh = deferred<unknown>();
    let loads = 0;
    const gateway = transport({
      getSnapshot: async () => {
        loads += 1;
        return loads === 1 ? snapshot(1) : staleRefresh.promise;
      },
      mutate: async () => ({ kind: "snapshot", snapshot: snapshot(2) }),
    });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway, onCatalogChanged });
    await controller.refresh({ refresh: false });

    const refresh = controller.refresh();
    await controller.mutate({ type: "update_harness", harnessInstanceId: "harness_one", displayName: "Latest" });
    staleRefresh.resolve(snapshot(1));
    await refresh;

    expect(controller.getState().snapshot?.revision).toBe(2);
    expect(onCatalogChanged).toHaveBeenCalledTimes(1);
  });

  it("reloads authoritative state after a revision conflict and never exposes raw errors", async () => {
    const onCatalogChanged = vi.fn();
    let loads = 0;
    const gateway = transport({
      getSnapshot: async () => snapshot(++loads),
      mutate: async () => {
        throw new ProviderSettingsTransportError("revision_conflict", "Anthropic sk-secret /private/path");
      },
    });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway, onCatalogChanged });
    await controller.refresh({ refresh: false });

    expect(await controller.mutate({ type: "update_harness", harnessInstanceId: "harness_one", displayName: "Conflict" })).toBe(false);
    expect(onCatalogChanged).toHaveBeenCalledTimes(1);

    expect(gateway.getSnapshot).toHaveBeenCalledTimes(2);
    expect(controller.getState().snapshot?.revision).toBe(2);
    expect(controller.getState().error).toBe("Provider settings changed. Latest settings were loaded.");
    expect(controller.getState().error).not.toContain("Anthropic");
  });

  it("keeps a selected harness while it exists and falls back after removal", async () => {
    let next = snapshot(1, ["harness_one", "harness_two"]);
    const gateway = transport({ getSnapshot: async () => next });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();
    controller.selectHarness("harness_two");

    next = snapshot(2, ["harness_one", "harness_two"]);
    await controller.refresh();
    expect(controller.getState().selectedHarnessId).toBe("harness_two");

    next = snapshot(3, ["harness_one"]);
    await controller.refresh();
    expect(controller.getState().selectedHarnessId).toBe("harness_one");
  });

  it("fails closed on malformed responses with an allowlisted generic message", async () => {
    const gateway = transport({ getSnapshot: async () => ({ secret: "sk-private" }) });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });

    await controller.refresh();

    expect(controller.getState().snapshot).toBeNull();
    expect(controller.getState().error).toBe("Provider settings are unavailable.");
  });

  it("caps tracked requests by aborting the oldest refresh", async () => {
    const signals: AbortSignal[] = [];
    const gateway = transport({
      getSnapshot: async (signal) => {
        signals.push(signal);
        return await new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        });
      },
    });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });

    const refreshes = Array.from({ length: 5 }, () => controller.refresh());
    await waitFor(() => expect(signals).toHaveLength(5));
    expect(signals[0]?.aborted).toBe(true);
    controller.dispose();
    await Promise.all(refreshes);
  });

  it("caps subscriptions rather than growing the listener registry indefinitely", () => {
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: transport() });
    const unsubscribers = Array.from({ length: 64 }, () => controller.subscribe(() => undefined));

    expect(() => controller.subscribe(() => undefined)).toThrow("subscription limit");
    unsubscribers.forEach((unsubscribe) => unsubscribe());
  });

  it("clears a retained login attempt after it expires or authentication succeeds", async () => {
    let next = snapshot(1);
    const gateway = transport({
      getSnapshot: async () => next,
      mutate: async () => {
        const responseSnapshot = snapshot(next.revision + 1);
        return {
          kind: "login_attempt",
          snapshot: {
            ...responseSnapshot,
            harnesses: responseSnapshot.harnesses.map((harness) => ({ ...harness, authState: "authenticating" })),
          },
          attempt: {
            id: "attempt_one",
            harnessInstanceId: "harness_one",
            accountId: null,
            method: "terminal",
            state: "pending",
            action: { kind: "open_terminal", terminalSessionId: "matrix-login" },
            expiresAt: "2026-08-30T10:10:00.000Z",
            safeFailure: null,
          },
        };
      },
    });
    const controller = new ProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway });
    await controller.refresh();
    await controller.mutate({ type: "start_login", harnessInstanceId: "harness_one", accountId: null, method: "terminal" });
    expect(controller.getState().connectionAttempt?.id).toBe("attempt_one");

    next = {
      ...snapshot(3),
      refreshedAt: "2026-08-30T10:11:00.000Z",
      harnesses: snapshot(3).harnesses.map((harness) => ({ ...harness, authState: "unauthenticated" })),
    };
    await controller.refresh();
    expect(controller.getState().connectionAttempt).toBeNull();

    await controller.mutate({ type: "start_login", harnessInstanceId: "harness_one", accountId: null, method: "terminal" });
    expect(controller.getState().connectionAttempt?.id).toBe("attempt_one");
    next = snapshot(4);
    await controller.refresh();
    expect(controller.getState().connectionAttempt).toBeNull();
  });
});

describe("useProviderSettingsController", () => {
  it("loads through React strict-mode effect replay", async () => {
    const firstLoad = deferred<unknown>();
    let loads = 0;
    const gateway = transport({
      getSnapshot: async () => {
        loads += 1;
        return loads === 1 ? firstLoad.promise : snapshot(1);
      },
    });
    const { result } = renderHook(
      () => useProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway }),
      { reactStrictMode: true },
    );

    await waitFor(() => expect(gateway.getSnapshot).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.snapshot?.revision).toBe(1));
  });

  it("disposes its controller after a real unmount", async () => {
    let signal: AbortSignal | undefined;
    const gateway = transport({
      getSnapshot: async (requestSignal) => {
        signal = requestSignal;
        return await new Promise<never>(() => undefined);
      },
    });
    const { unmount } = renderHook(
      () => useProviderSettingsController({ identityKey: "owner-a:primary", transport: gateway }),
    );

    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    await act(async () => Promise.resolve());
    expect(signal?.aborted).toBe(true);
  });

  it("clears prior-owner state immediately and ignores its late response", async () => {
    const ownerALoad = deferred<unknown>();
    const ownerA = transport({ getSnapshot: async () => ownerALoad.promise });
    const ownerB = transport({ getSnapshot: async () => snapshot(20, ["harness_two"]) });
    const { result, rerender } = renderHook(
      ({ identityKey, currentTransport }) => useProviderSettingsController({
        identityKey,
        transport: currentTransport,
      }),
      { initialProps: { identityKey: "owner-a:primary", currentTransport: ownerA as ProviderSettingsTransport } },
    );

    expect(result.current.snapshot).toBeNull();
    rerender({ identityKey: "owner-b:primary", currentTransport: ownerB });
    expect(result.current.snapshot).toBeNull();

    await waitFor(() => expect(result.current.snapshot?.revision).toBe(20));
    await act(async () => ownerALoad.resolve(snapshot(10)));
    expect(result.current.snapshot?.revision).toBe(20);
    expect(result.current.identityKey).toBe("owner-b:primary");
  });
});

it("refreshes negotiated account details after a confirmed mutation without treating metadata failure as mutation failure", async () => {
  const initial = snapshot(1);
  const account = { id: "native", providerId: "openai", displayName: "Codex", authMethod: "terminal", authState: "authenticated", lastCheckedAt: checkedAt, accessSourceId: "source_matrix", dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 } };
  initial.modelProviders.push({ id: "openai", displayName: "OpenAI", models: [] });
  initial.accessSources.push({ ...initial.accessSources[0]!, id: "source_native", kind: "provider_account", fundingKind: "owner_account", providerId: "openai", accountId: "native", eligibleModelIds: [] });
  account.accessSourceId = "source_native";
  initial.accounts = [account] as never;
  const changed = { ...initial, revision: 2, projectionOf: { ...initial.projectionOf, revision: 2 } };
  const enriched = structuredClone(changed);
  enriched.accounts[0]!.connectionDetails = { email: "owner@example.com", planName: "ChatGPT Plus" };
  const getSnapshot = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(enriched).mockRejectedValueOnce(new Error("metadata unavailable"));
  const controller = new ProviderSettingsController({ identityKey: "owner", transport: { getSnapshot, mutate: vi.fn().mockResolvedValue({ kind: "snapshot", snapshot: changed }) } });
  await controller.refresh();
  expect(await controller.mutate({ type: "update_harness", harnessInstanceId: "harness_one", displayName: "Renamed" })).toBe(true);
  expect(controller.getState().snapshot?.accounts[0]?.connectionDetails?.planName).toBe("ChatGPT Plus");
  expect(getSnapshot).toHaveBeenLastCalledWith(expect.any(AbortSignal), { refresh: false });
  expect(await controller.mutate({ type: "update_harness", harnessInstanceId: "harness_one", displayName: "Renamed again" })).toBe(true);
  expect(controller.getState().error).toBeNull();
  controller.dispose();
});

it("retains login handoff recovery feedback after accepting negotiated native identity", async () => {
  const changed = snapshot(2);
  changed.harnesses[0]!.authState = "authenticating";
  changed.accounts = [{ id: "native", providerId: "openai", displayName: "Codex", authMethod: "terminal", authState: "authenticated", lastCheckedAt: checkedAt, accessSourceId: "source_native", dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 } }];
  changed.modelProviders.push({ id: "openai", displayName: "OpenAI", models: [] });
  changed.accessSources.push({ ...changed.accessSources[0]!, id: "source_native", kind: "provider_account", fundingKind: "owner_account", providerId: "openai", accountId: "native", eligibleModelIds: [] });
  const enriched = structuredClone(changed);
  enriched.accounts[0]!.connectionDetails = { email: "owner@example.com", planName: "ChatGPT Plus" };
  const getSnapshot = vi.fn().mockResolvedValueOnce(snapshot(1)).mockResolvedValueOnce(enriched);
  const controller = new ProviderSettingsController({ identityKey: "owner", transport: { getSnapshot, mutate: vi.fn().mockResolvedValue({ kind: "login_attempt", snapshot: changed, attempt: { id: "attempt_one", harnessInstanceId: "harness_one", accountId: null, method: "terminal", state: "pending", action: { kind: "open_terminal", terminalSessionId: "matrix-login" }, expiresAt: "2026-08-30T10:10:00.000Z", safeFailure: null } }) } });
  await controller.refresh();
  expect(await controller.mutate({ type: "start_login", harnessInstanceId: "harness_one", accountId: null, method: "terminal" }, { onLoginAction: async () => { throw new Error("private handoff failure"); } })).toBe(true);
  expect(controller.getState().snapshot?.accounts[0]?.connectionDetails?.email).toBe("owner@example.com");
  expect(controller.getState().connectionAttempt?.id).toBe("attempt_one");
  expect(controller.getState().error).toBe("Sign-in started. Use Continue to open it again.");
  controller.dispose();
});


it("separates capability discovery refreshes from native observation timestamps", async () => {
  const gateway = transport();
  const controller = new ProviderSettingsController({ identityKey: "owner:primary", transport: gateway });
  await controller.refresh({ refresh: false });
  expect(controller.getState().capabilityRefreshRevision).toBe(1);
  const renewed = { ...snapshot(1), refreshedAt: "2026-08-30T10:00:20.000Z" };
  gateway.getSnapshot.mockResolvedValue(renewed);
  await controller.refreshNativeAuthentication(new AbortController().signal);
  expect(controller.getState().snapshot?.refreshedAt).toBe(renewed.refreshedAt);
  expect(controller.getState().capabilityRefreshRevision).toBe(1);
  await controller.refresh();
  expect(controller.getState().capabilityRefreshRevision).toBe(2);
  // Mutations refresh discovery even when the service's clock has not advanced.
  expect(await controller.mutate({ type: "set_harness_enabled", harnessInstanceId: "harness_one", enabled: false })).toBe(true);
  expect(controller.getState().capabilityRefreshRevision).toBe(3);
  gateway.getSnapshot.mockResolvedValue(snapshot(2));
  await controller.refreshForConnection({ id: "login-receipt", harnessInstanceId: "harness_one", kind: "login", state: "succeeded",
    expiresAt: "2026-08-30T10:10:00.000Z", deviceCode: null, authorizationUrl: null, terminalSessionId: null, safeFailure: null });
  expect(gateway.getSnapshot).toHaveBeenLastCalledWith(expect.any(AbortSignal), { refresh: false });
  expect(controller.getState().capabilityRefreshRevision).toBe(4);
  // Installation workflows use the same connection refresh without a login receipt.
  await controller.refreshForConnection();
  expect(controller.getState().capabilityRefreshRevision).toBe(5);
  gateway.getSnapshot.mockRejectedValueOnce(new Error("synthetic unavailable"));
  await controller.refresh();
  expect(controller.getState().capabilityRefreshRevision).toBe(5);
  controller.dispose();
});

it("refreshes capabilities after a native observation discovers an owner configuration revision", async () => {
  const gateway = transport();
  const controller = new ProviderSettingsController({ identityKey: "owner:primary", transport: gateway });
  await controller.refresh({ refresh: false });
  gateway.getSnapshot.mockResolvedValue(snapshot(2));
  await controller.refreshNativeAuthentication(new AbortController().signal);
  expect(controller.getState().capabilityRefreshRevision).toBe(2);
  controller.dispose();
});

it("reloads Settings connection choices when a local Codex sign-in appears or disappears", async () => {
  const initial = snapshot(1);
  initial.modelProviders.push({ id: "openai", displayName: "OpenAI", models: [] });
  initial.accounts.push({ id: "owner_codex", providerId: "openai", displayName: "Codex", accessSourceId: "owner_openai_profile",
    authMethod: "terminal", authState: "unknown", lastCheckedAt: null, dependencies: { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 0 } });
  initial.accessSources.push({ ...initial.accessSources[0]!, id: "owner_openai_profile", kind: "provider_account", fundingKind: "owner_account",
    providerId: "openai", accountId: "owner_codex", eligibleModelIds: [] });
  const detected = structuredClone(initial);
  detected.accessSources[1]!.localObservation = { state: "present_unverified", checkedAt, staleAfter: "2026-08-30T10:00:30.000Z" };
  const renewed = structuredClone(detected);
  renewed.refreshedAt = "2026-08-30T10:00:10.000Z";
  renewed.accessSources[1]!.localObservation = { ...detected.accessSources[1]!.localObservation!, staleAfter: "2026-08-30T10:00:40.000Z" };
  const expired = { ...renewed, refreshedAt: "2026-08-30T10:00:41.000Z" };
  const onCatalogChanged = vi.fn();
  const gateway = transport();
  gateway.getSnapshot.mockResolvedValueOnce(initial).mockResolvedValueOnce(detected).mockResolvedValueOnce(renewed).mockResolvedValueOnce(expired);
  const controller = new ProviderSettingsController({ identityKey: "owner:primary", transport: gateway, onCatalogChanged });
  await controller.refresh({ refresh: false });
  expect(controller.getState().capabilityRefreshRevision).toBe(1);
  for (const revision of [2, 2, 3]) {
    await controller.refreshNativeAuthentication(new AbortController().signal);
    expect(controller.getState().capabilityRefreshRevision).toBe(revision);
  }
  expect(onCatalogChanged).not.toHaveBeenCalled();
  controller.dispose();
});
