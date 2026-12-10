// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import type { MatrixAnthropicConnectionClient } from "../../packages/ui/src/agents-providers/matrix-anthropic-connection-client.js";
import type { BrowserSpeechClient } from "../../packages/ui/src/speech/browser-client.js";

const mocks = vi.hoisted(() => ({
  controller: vi.fn(),
  view: vi.fn((props: { snapshot: unknown }) => (
    <div data-testid="shared-agents-providers-view">{props.snapshot ? "ready" : "missing"}</div>
  )),
}));

vi.mock("@matrix-os/ui", async () => ({
  ...await import("../../packages/ui/src/provider-projection-paths.js"),
  ...await import("../../packages/ui/src/agents-providers/provider-workflow-client.js"),
  ...await import("../../packages/ui/src/agents-providers/ThisComputerCard.js"),
  ...await import("../../packages/ui/src/agents-providers/harness-catalog-rows.js"),
  ...await import("../../packages/ui/src/agents-providers/matrix-anthropic-connection-client.js"),
  ...await import("../../packages/ui/src/speech/browser-client.js"),
  ...await import("../../packages/ui/src/chat-usage/client.js"),
  // Analytics has separate real-panel and runtime-identity coverage.
  ChatUsagePanel: () => null,
  AgentsProvidersView: mocks.view,
  useProviderSettingsController: mocks.controller,
  sessionProviderSettingsSnapshotCache: undefined,
}));

import AgentsProvidersAdapter from "../../desktop/src/renderer/src/features/settings/AgentsProvidersAdapter";
import { useStudioTarget } from "../../desktop/src/renderer/src/features/studio/studio-actions";
import * as providerActions from "../../desktop/src/renderer/src/features/settings/provider-settings-desktop-adapter";

describe("desktop shared agents and providers adapter", () => {
  beforeEach(() => {
    mocks.controller.mockReset();
    mocks.view.mockClear();
    mocks.controller.mockReturnValue({
      snapshot: { revision: 1 },
      selectedHarnessId: "harness_codex",
      connectionAttempt: null,
      busy: false,
      error: null,
      onSelectHarness: vi.fn(),
      refresh: vi.fn(),
      mutate: vi.fn(),
    });
    const pinned = { get: vi.fn(), post: vi.fn() };
    useConnection.setState({
      status: "signed-in",
      handle: "alice",
      userId: "user_alice",
      platformHost: "https://app.matrix-os.com",
      runtimeSlot: "vm-2",
      authGeneration: 7,
      api: { forRuntime: vi.fn(() => pinned) } as never,
    });
  });

  afterEach(() => {
    cleanup();
    useStudioTarget.setState(useStudioTarget.getInitialState(), true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useConnection.setState(useConnection.getInitialState(), true);
  });

  it("keeps provider recovery in Agents & providers", () => {
    const refresh = vi.fn();
    mocks.controller.mockReturnValue({
      snapshot: null, selectedHarnessId: null, connectionAttempt: null,
      busy: false, error: "Provider settings are unavailable.", refresh, mutate: vi.fn(), onSelectHarness: vi.fn(),
    });
    render(<AgentsProvidersAdapter />);

    expect(screen.queryByText("GitHub Developer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry provider settings" }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("binds the Settings dictation allowance read to the selected Electron runtime", async () => {
    const capabilities = {
      contractVersion: 1,
      previewQuota: { mode: "preview", requestLimit: 25, requestsUsed: 1, requestsRemaining: 24,
        maxConcurrency: 1, expiresAt: "2026-10-20T16:45:00.000Z" },
      fileTranscription: { status: "ready", dictation: { enabled: true, maxBytes: 1_024,
        maxDurationMs: 120_000, maxTranscriptChars: 32_000, supportedMediaTypes: ["audio/wav"], languageHints: false },
        ownerAudio: { enabled: false } },
    };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(capabilities));
    vi.stubGlobal("fetch", fetcher);
    render(<AgentsProvidersAdapter />);
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as { speechClient: BrowserSpeechClient };

    await expect(props.speechClient.capabilities()).resolves.toMatchObject({
      previewQuota: { requestsRemaining: 24 },
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://app.matrix-os.com/api/speech/capabilities?runtime=vm-2&dictation=extended",
      expect.objectContaining({ method: "GET", credentials: "include", redirect: "error" }),
    );
  });

  it.each(["runtime", "owner", "user ID", "credential", "unmount"])(
    "cancels checkout and rejects a late URL after %s changes in the rendered caller",
    async (change) => {
      let release!: (value: unknown) => void;
      let requestSignal!: AbortSignal;
      const post = vi.fn((_path, _body, options) => {
        requestSignal = options.signal;
        return new Promise((resolve) => { release = resolve; });
      });
      const openExternal = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("operator", { invoke: openExternal });
      useConnection.setState({ api: { post, forRuntime: vi.fn(() => ({})) } as never });
      const view = render(<AgentsProvidersAdapter />);
      const props = mocks.view.mock.calls.at(-1)![0] as unknown as {
        onAddCredit: (source: string, packageId: "usd_5", requestId: string) => Promise<void>;
      };
      let pending!: Promise<boolean>;
      act(() => {
        pending = props.onAddCredit("matrix", "usd_5", crypto.randomUUID()).then(() => true, () => false);
      });
      if (change === "unmount") view.unmount();
      else act(() => useConnection.setState(change === "runtime" ? { runtimeSlot: "other" }
        : change === "owner" ? { handle: "bob" }
        : change === "user ID" ? { userId: "user_other" } : { authGeneration: 8 }));
      release({ url: "https://checkout.stripe.com/c/pay/cs_previous" });
      let completed!: boolean;
      await act(async () => { completed = await pending; });
      expect({ completed, aborted: requestSignal.aborted, opens: openExternal.mock.calls.length })
        .toEqual({ completed: false, aborted: true, opens: 0 });
      expect(post).toHaveBeenCalledOnce();
    },
  );

  it("does not start checkout from a callback whose rendered scope has left", async () => {
    const post = vi.fn().mockResolvedValue({ url: "https://checkout.stripe.com/c/pay/cs_stale" });
    const openExternal = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("operator", { invoke: openExternal });
    useConnection.setState({ api: { post, forRuntime: vi.fn(() => ({})) } as never });
    const view = render(<AgentsProvidersAdapter />);
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as {
      onAddCredit: (source: string, packageId: "usd_5", requestId: string) => Promise<void>;
    };
    view.unmount();
    await expect(props.onAddCredit("matrix", "usd_5", crypto.randomUUID())).rejects.toThrow("Checkout unavailable");
    expect(post).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("opens checkout once while the rendered identity and lifetime are current", async () => {
    const post = vi.fn().mockResolvedValue({ url: "https://checkout.stripe.com/c/pay/cs_current" });
    const openExternal = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("operator", { invoke: openExternal });
    useConnection.setState({ api: { post, forRuntime: vi.fn(() => ({})) } as never });
    render(<React.StrictMode><AgentsProvidersAdapter /></React.StrictMode>);
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as {
      onAddCredit: (source: string, packageId: "usd_5", requestId: string) => Promise<void>;
    };
    await act(() => props.onAddCredit("matrix", "usd_5", crypto.randomUUID()));
    expect(post).toHaveBeenCalledOnce();
    expect(openExternal).toHaveBeenCalledExactlyOnceWith("shell:open-external", {
      url: "https://checkout.stripe.com/c/pay/cs_current",
    });
  });

  it("rechecks the live identity immediately before opening, even before scope cleanup", async () => {
    let signalWasAborted = true;
    const post = vi.fn(async (_path, _body, options) => ({
      get url() {
        signalWasAborted = options.signal.aborted;
        useConnection.setState({ authGeneration: 8 });
        return "https://checkout.stripe.com/c/pay/cs_previous";
      },
    }));
    const openExternal = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("operator", { invoke: openExternal });
    useConnection.setState({ api: { post, forRuntime: vi.fn(() => ({})) } as never });
    render(<AgentsProvidersAdapter />);
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as {
      onAddCredit: (source: string, packageId: "usd_5", requestId: string) => Promise<void>;
    };
    let completed!: boolean;
    await act(async () => {
      completed = await props.onAddCredit("matrix", "usd_5", crypto.randomUUID()).then(() => true, () => false);
    });
    expect(signalWasAborted).toBe(false);
    expect(completed).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("keeps the hosted provider transport unmounted for an unpaired This Mac or another selected computer", () => {
    useStudioTarget.getState().setSelection("local");
    render(<AgentsProvidersAdapter studioRoutes />);
    expect(screen.getByText(/Connect This (Mac|computer) to manage its providers\./)).toBeTruthy();
    expect(mocks.controller).not.toHaveBeenCalled();
    expect(useConnection.getState().api?.forRuntime).not.toHaveBeenCalled();

    act(() => useStudioTarget.getState().setSelection("computer:vm-2"));
    expect(screen.getByTestId("shared-agents-providers-view")).toBeTruthy();
    const calls = mocks.controller.mock.calls.length;
    act(() => useStudioTarget.getState().setSelection("computer:other"));
    expect(screen.queryByTestId("shared-agents-providers-view")).toBeNull();
    expect(mocks.controller).toHaveBeenCalledTimes(calls);
  });

  // #14d (QA Laptop, fid-harness trace): a workflow reply that lands while the Studio selection still names the
  // pre-switch computer fails the identity check and is dropped; when the selection catches up nothing rebuilt the
  // client, so capabilities were never read again and gated actions (Turn on) stayed hidden. The selection is a real
  // dependency now: a change gives the view a new workflow client, which re-reads capabilities.
  it("gives the view a new workflow client when the Studio selection changes, so it re-reads capabilities", () => {
    useStudioTarget.getState().setSelection("all");
    render(<AgentsProvidersAdapter studioRoutes />);
    const first = mocks.view.mock.calls.at(-1)?.[0]?.workflowClient;
    expect(first).toBeTruthy();
    act(() => useStudioTarget.getState().setSelection("computer:vm-2"));
    const second = mocks.view.mock.calls.at(-1)?.[0]?.workflowClient;
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it("requests discovery on the selected runtime when All harnesses opens without a computer binding", async () => {
    const read = vi.fn(async (_url: string) => null);
    useConnection.setState({ api: { forRuntime: vi.fn(() => ({ get: read, post: vi.fn() })) } as never });
    render(<AgentsProvidersAdapter studioRoutes />);

    const transport = mocks.controller.mock.calls.at(-1)?.[0].transport as { getSnapshot(signal: AbortSignal): Promise<unknown> };
    const open = mocks.view.mock.calls.at(-1)?.[0] as unknown as { onHarnessesOpen(open: boolean): void };
    await expect(transport.getSnapshot(new AbortController().signal)).rejects.toThrow();
    act(() => open.onHarnessesOpen(true));
    await expect(transport.getSnapshot(new AbortController().signal)).rejects.toThrow();

    expect(read.mock.calls.map(([url]) => String(url).includes("includeHarnessDiscovery=true"))).toEqual([false, true]);
  });

  // #14d (QA Laptop): a good capabilities reply was still dropped by the identity check. The check now names the
  // first false term (names only, no values) so the next Laptop run tells which. Fault: a silent, unexplained drop.
  it("names the false identity term when a scoped workflow request is refused", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<AgentsProvidersAdapter />);
    const client = mocks.view.mock.calls.at(-1)?.[0]?.workflowClient as { capabilities(signal: AbortSignal): Promise<unknown> };
    act(() => useConnection.setState({ authGeneration: 8 }));
    await expect(client.capabilities(new AbortController().signal)).rejects.toThrow();
    // A new credential remounts the scope here, so the old client's first false term is its ended lifetime.
    expect(warn).toHaveBeenCalledWith("[provider-settings] identity check failed:",
      expect.stringMatching(/^(lifetime|binding-aborted|identity-key|selection)$/), "vm-2");
  });

  // #14d root cause (Visual QA on 76e1a14dcf: 'identity check failed: lifetime'): React runs the child view's
  // effects before the adapter's own, so a capabilities read started in the view's mount effect met a lifetime that
  // didn't exist yet, was refused before it left Electron, and was never retried. The lifetime exists before any
  // child effect now. Fault: capability-gated actions hidden on every fresh mount (first seen on QA Laptop).
  it("lets the view's mount-time capability read through on the first commit", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const get = vi.fn(async () => []);
    useConnection.setState({ api: { forRuntime: vi.fn(() => ({ get, post: vi.fn() })) } as never });
    mocks.view.mockImplementationOnce((props: { workflowClient?: { capabilities(signal: AbortSignal): Promise<unknown> } }) => {
      React.useEffect(() => { void props.workflowClient?.capabilities(new AbortController().signal).catch(() => undefined); }, [props.workflowClient]);
      return <div data-testid="shared-agents-providers-view">ready</div>;
    });
    render(<AgentsProvidersAdapter />);
    await waitFor(() => expect(get).toHaveBeenCalledWith(expect.stringContaining("/workflows/"), expect.anything()));
    expect(warn).not.toHaveBeenCalledWith("[provider-settings] identity check failed:", "lifetime", expect.anything());
  });

  it("renders the shared view with an owner-, runtime-, and credential-scoped controller", () => {
    render(<AgentsProvidersAdapter />);

    expect(screen.getByTestId("shared-agents-providers-view").textContent).toBe("ready");
    expect(mocks.controller).toHaveBeenCalledWith(expect.objectContaining({
      identityKey: "signed-in|alice|user_alice|https://app.matrix-os.com|vm-2|7",
      transport: expect.objectContaining({
        getSnapshot: expect.any(Function),
        mutate: expect.any(Function),
      }),
    }));
    expect(useConnection.getState().api?.forRuntime).toHaveBeenCalledWith("vm-2");
  });

  it("revalidates Chat once when Settings first observes provider state changed outside Electron", () => {
    const view = render(<AgentsProvidersAdapter />);

    expect(useConnection.getState().providerCatalogGeneration).toBe(1);

    view.rerender(<AgentsProvidersAdapter />);
    expect(useConnection.getState().providerCatalogGeneration).toBe(1);
  });

  it.each(["runtime", "owner", "credential"])("passes the real Matrix connection client and rejects stale calls after %s changes", async change => {
    const observation = { connectionId: "matrix_anthropic_api", providerId: "anthropic", executionKind: "direct_pi", billingKind: "api_key",
      revision: 0, enabled: false, credentialGeneration: null, sourceCredentialGeneration: null,
      state: "disconnected", models: [], actions: ["connect"], checkedAt: null, staleAfter: null,
      supports: { rootChat: true, recipeBots: true } };
    const get = vi.fn().mockResolvedValue(observation);
    const forRuntime = vi.fn(() => ({ get, post: vi.fn() }));
    useConnection.setState({ api: { forRuntime } as never });
    render(<AgentsProvidersAdapter />);
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as { matrixAnthropicClient: MatrixAnthropicConnectionClient };
    const signal = new AbortController().signal;
    await expect(props.matrixAnthropicClient.status(signal)).resolves.toEqual(observation);
    expect(get).toHaveBeenCalledExactlyOnceWith("/api/ai/matrix-connections/anthropic",
      expect.objectContaining({ signal, maxBytes: 65536, timeoutMs: 15000 }));
    act(() => useConnection.setState(change === "runtime" ? { runtimeSlot: "other" }
      : change === "owner" ? { handle: "bob" } : { authGeneration: 8 }));
    await expect(props.matrixAnthropicClient.status(signal)).rejects.toThrow("Provider action is unavailable.");
    expect(get).toHaveBeenCalledOnce();
    const current = mocks.view.mock.calls.at(-1)![0] as unknown as { matrixAnthropicClient: MatrixAnthropicConnectionClient };
    expect(current.matrixAnthropicClient).not.toBe(props.matrixAnthropicClient);
    await expect(current.matrixAnthropicClient.status(signal)).resolves.toEqual(observation);
    expect(forRuntime).toHaveBeenLastCalledWith(change === "runtime" ? "other" : "vm-2");
  });

  it("invalidates Chat only from accepted Settings callbacks for the current scope", () => {
    render(<AgentsProvidersAdapter />);
    const accepted = mocks.controller.mock.calls.at(-1)![0].onCatalogChanged;
    expect(useConnection.getState().providerCatalogGeneration).toBe(1);
    act(() => accepted());
    expect(useConnection.getState().providerCatalogGeneration).toBe(2);
    act(() => useConnection.setState({ authGeneration: 8 }));
    expect(useConnection.getState().providerCatalogGeneration).toBe(3);
    act(() => accepted());
    expect(useConnection.getState().providerCatalogGeneration).toBe(3);
    const current = mocks.controller.mock.calls.at(-1)![0].onCatalogChanged;
    act(() => current());
    expect(useConnection.getState().providerCatalogGeneration).toBe(4);
    act(() => useConnection.setState({ runtimeSlot: "other" }));
    expect(useConnection.getState().providerCatalogGeneration).toBe(5);
    act(() => current());
    expect(useConnection.getState().providerCatalogGeneration).toBe(5);
    const previousUser = mocks.controller.mock.calls.at(-1)![0].onCatalogChanged;
    act(() => useConnection.setState({ userId: "user_other" }));
    expect(useConnection.getState().providerCatalogGeneration).toBe(6);
    act(() => previousUser());
    expect(useConnection.getState().providerCatalogGeneration).toBe(6);
    const currentUser = mocks.controller.mock.calls.at(-1)![0].onCatalogChanged;
    act(() => currentUser());
    expect(useConnection.getState().providerCatalogGeneration).toBe(7);
  });

  it.each([
    { boundary: "trusted credential generation", change: { authGeneration: 8 },
      identityKey: "signed-in|alice|user_alice|https://app.matrix-os.com|vm-2|8" },
    { boundary: "owner user ID with the same handle", change: { userId: "user_other" },
      identityKey: "signed-in|alice|user_other|https://app.matrix-os.com|vm-2|7" },
  ])("changes controller identity when the $boundary changes", ({ change, identityKey }) => {
    render(<AgentsProvidersAdapter />);
    act(() => useConnection.setState(change));

    expect(mocks.controller).toHaveBeenLastCalledWith(expect.objectContaining({
      identityKey,
    }));
  });

  it("rejects a connection refresh result after trusted runtime generation changes", async () => {
    let release!: (snapshot: unknown) => void;
    const refreshForConnection = vi.fn(() => new Promise((done) => { release = done; }));
    mocks.controller.mockReturnValue({ ...mocks.controller.mock.results[0]?.value,
      snapshot: { revision: 1 }, refreshForConnection, onSelectHarness: vi.fn(), refresh: vi.fn(), mutate: vi.fn() });
    render(<AgentsProvidersAdapter />);
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as { onRefreshForConnection: () => Promise<unknown> };
    const pending = props.onRefreshForConnection();
    act(() => useConnection.setState({ authGeneration: 8 }));
    release({ revision: 2 });
    expect(await pending).toBeNull();
  });

  it("offers a safe retry when the initial provider snapshot cannot load", () => {
    const refresh = vi.fn();
    mocks.controller.mockReturnValue({
      snapshot: null,
      selectedHarnessId: null,
      connectionAttempt: null,
      busy: false,
      error: "unsafe upstream detail must not render",
      onSelectHarness: vi.fn(),
      refresh,
      mutate: vi.fn(),
    });
    render(<AgentsProvidersAdapter />);

    expect(screen.queryByText("unsafe upstream detail must not render")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry provider settings" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it.each(["open_terminal", "open_browser"])("opens a new %s login action once and never on render", async (kind) => {
    const terminal = vi.spyOn(providerActions, "openExistingProviderTerminalSession").mockResolvedValue(true);
    const browser = vi.spyOn(providerActions, "openProviderAuthorizationPath").mockResolvedValue(true);
    const action = kind === "open_terminal"
      ? { kind, terminalSessionId: "provider-login" }
      : { kind, authorizationPath: "/api/ai/providers/login-attempts/attempt-1/authorize" };
    const mutate = vi.fn(async (_intent, options) => {
      options.onLoginAction(action);
      return true;
    });
    mocks.controller.mockReturnValue({ ...mocks.controller(), mutate });
    render(<AgentsProvidersAdapter />);
    expect(terminal).not.toHaveBeenCalled();
    expect(browser).not.toHaveBeenCalled();
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as { onMutate: (intent: unknown) => Promise<boolean> };
    await act(() => props.onMutate({ type: "start_login", harnessInstanceId: "harness_codex", accountId: null, method: "terminal" }));
    expect(kind === "open_terminal" ? terminal : browser).toHaveBeenCalledTimes(1);
    expect(kind === "open_terminal" ? browser : terminal).not.toHaveBeenCalled();
  });

  it("drops delayed sign-in actions after the credential generation changes", async () => {
    const terminal = vi.spyOn(providerActions, "openExistingProviderTerminalSession").mockResolvedValue(true);
    let deliver: (action: unknown) => void = () => {};
    const mutate = vi.fn(async (_intent, options) => { deliver = options.onLoginAction; return true; });
    mocks.controller.mockReturnValue({ ...mocks.controller(), mutate });
    render(<AgentsProvidersAdapter />);
    const props = mocks.view.mock.calls.at(-1)![0] as unknown as { onMutate: (intent: unknown) => Promise<boolean> };
    await act(() => props.onMutate({ type: "start_login", harnessInstanceId: "harness_codex", accountId: null, method: "terminal" }));
    act(() => useConnection.setState({ authGeneration: 8 }));
    deliver({ kind: "open_terminal", terminalSessionId: "provider-login" });
    expect(terminal).not.toHaveBeenCalled();
  });
});
