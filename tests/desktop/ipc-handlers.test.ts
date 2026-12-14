import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerIpcHandlers, type HandlerContext } from "../../desktop/src/main/ipc/handlers";
import { AppError } from "../../desktop/src/shared/app-error";
import { resolveShortcuts } from "@matrix-os/contracts/keyboard-shortcuts";
import { createSenderPolicy } from "../../desktop/src/main/ipc/sender-policy";
import { createMainWindowActionGate } from "../../desktop/src/main/installed-apps/main-window-actions";

const nativeNotifications = vi.hoisted(() => ({ show: vi.fn(), click: undefined as (() => void) | undefined }));
vi.mock("electron", () => ({
  Notification: class {
    static isSupported() { return true; }
    once(event: string, callback: () => void) { if (event === "click") nativeNotifications.click = callback; }
    show() { nativeNotifications.show(); }
  },
  powerMonitor: { on: vi.fn(), off: vi.fn(), getSystemIdleTime: () => 0, getSystemIdleState: () => "active" },
}));

const SHORTCUT_SNAPSHOT = {
  platform: "mac",
  overrides: { version: 1, overrides: {} },
  effective: resolveShortcuts(null, "mac"),
};

type IpcListener = (event: unknown, payload: unknown) => Promise<unknown> | unknown;

function makeHarness(overrides: Partial<HandlerContext> = {}) {
  const listeners = new Map<string, IpcListener>();
  const ipcMain = {
    handle: vi.fn((channel: string, listener: IpcListener) => {
      listeners.set(channel, listener);
    }),
  };
  const ctx = {
    auth: {
      startDeviceFlow: vi.fn(),
      poll: vi.fn(),
      getStatus: vi.fn(),
      signOut: vi.fn(),
      expireSession: vi.fn(),
      confirmSessionExpired: vi.fn(),
      selectRuntime: vi.fn(),
    },
    store: {
      get: vi.fn(),
      setUnknown: vi.fn(),
      setPanelLayout: vi.fn(),
    },
    embeds: {
      open: vi.fn(),
      setBounds: vi.fn(),
      setActive: vi.fn(),
      deactivate: vi.fn(),
      suspendAll: vi.fn(),
      reload: vi.fn(),
      close: vi.fn(),
      retryAuth: vi.fn(),
    },
    openExternal: vi.fn(),
    setBadgeCount: vi.fn(),
    notify: vi.fn(),
    onRuntimeChanged: vi.fn(),
    checkUpdate: vi.fn(async () => ({ status: "disabled" })),
    getUpdateSnapshot: vi.fn(() => ({ status: "disabled" })),
    installUpdate: vi.fn(() => false),
    toggleWindowMaximize: vi.fn(),
    getWindowFullscreen: vi.fn(() => false),
    nativeActionsReady: vi.fn(),
    authorizeSender: vi.fn(() => true),
    openTerminalWindow: vi.fn(async () => undefined),
    focusMainWindow: vi.fn(),
    setTitlebarOverlay: vi.fn(),
    getWhatsNew: vi.fn(async () => ({ release: null, shouldOpen: false })),
    acknowledgeWhatsNew: vi.fn(async () => undefined),
    getAppVersion: vi.fn(() => "1.4.0-canary.2"),
    buildSource: null,
    completeAnalyticsFlush: vi.fn(),
    fetchSupportIdentity: vi.fn(async () => ({ status: "unavailable" })),
    fetchRuntimeSummary: vi.fn(),
    fetchHermesConfiguration: vi.fn(),
    fetchHermesEnvironment: vi.fn(),
    updateHermesConfiguration: vi.fn(),
    setHermesCredential: vi.fn(),
    removeHermesCredential: vi.fn(),
    fetchProjectWorkspace: vi.fn(),
    fetchReviewSummaries: vi.fn(),
    fetchReviewSnapshot: vi.fn(),
    fetchFileBrowse: vi.fn(),
    fetchFileSearch: vi.fn(),
    fetchFileContent: vi.fn(),
    saveFileContent: vi.fn(),
    downloadFile: vi.fn(async () => ({ status: "saved" })),
    cancelFileDownload: vi.fn(() => ({ ok: true })),
    uploadOrganizationDrive: vi.fn(async () => ({ status: "cancelled" })),
    downloadOrganizationDrive: vi.fn(async () => ({ status: "cancelled" })),
    cancelOrganizationDriveTransfer: vi.fn(() => ({ ok: true })),
    prepareSourceCommit: vi.fn(),
    createSourcePullRequest: vi.fn(),
    fetchThreadSnapshot: vi.fn(),
    subscribeThreadEvents: vi.fn(),
    unsubscribeThreadEvents: vi.fn(),
    submitApprovalDecision: vi.fn(),
    submitInputAnswer: vi.fn(),
    createAgentThread: vi.fn(),
    createAgentTurn: vi.fn(),
    shortcuts: {
      snapshot: vi.fn(() => SHORTCUT_SNAPSHOT),
      set: vi.fn(async () => SHORTCUT_SNAPSHOT),
      setRecording: vi.fn(),
      setTerminalClaims: vi.fn(),
    },
    ...overrides,
  } as unknown as HandlerContext;

  registerIpcHandlers(ipcMain, ctx);

  return {
    ctx,
    invoke(channel: string, payload: unknown = {}, event: unknown = {}) {
      const listener = listeners.get(channel);
      if (!listener) throw new Error(`missing listener: ${channel}`);
      return listener(event, payload);
    },
  };
}

describe("registerIpcHandlers", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("only cancels the exact pending Studio runtime selection", async () => {
    const harness = makeHarness();
    const id = "e37b53c6-2232-4c12-8d21-e4b45cdba403";
    let activeSignal!: AbortSignal;
    vi.mocked(harness.ctx.auth.selectRuntime).mockImplementation((_slot, signal) => {
      activeSignal = signal!;
      return new Promise((_resolve, reject) => {
        activeSignal.addEventListener("abort", () => reject(new Error("Computer switch failed. Try again.")), { once: true });
      });
    });
    const selection = expect(harness.invoke("runtime:select", { slot: "review", selectionId: id })).rejects.toThrow("internal error");
    await harness.invoke("runtime:cancel-selection", { selectionId: "e37b53c6-2232-4c12-8d21-e4b45cdba404" });
    expect(activeSignal.aborted).toBe(false);
    await harness.invoke("runtime:cancel-selection", { selectionId: id });
    await selection;
    expect(activeSignal.aborted).toBe(true);
    expect(harness.ctx.onRuntimeChanged).not.toHaveBeenCalled();
  });

  it("allows local kernel alerts while the gateway owns routing and blocks managed targets on legacy IPC", async () => {
    const sockets: TestSocket[] = [];
    class TestSocket extends EventTarget {
      readyState = 1;
      constructor() { super(); sockets.push(this); }
      send() {}
      close() {}
      receive(frame: unknown) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) })); }
    }
    const session = { runtimeSlot: "primary", authGeneration: 3 };
    let authGeneration = session.authGeneration;
    const auth = { getToken: () => "fixture-token", getStatus: () => ({ ...session, authGeneration, signedIn: true,
      platformHost: "https://runtime.example" }) } as unknown as HandlerContext["auth"];
    const store = { get: async () => "10000000-0000-4000-8000-000000000001" } as unknown as HandlerContext["store"];
    const open = vi.fn(), setBadge = vi.fn();
    nativeNotifications.show.mockClear();
    nativeNotifications.click = undefined;
    vi.stubGlobal("WebSocket", TestSocket);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    const { createDesktopNotificationRuntime } = await import("../../desktop/src/main/notification-runtime");
    const runtime = await createDesktopNotificationRuntime({ auth, store, appVersion: "1", window: () => null, open, setBadge });
    try {
      sockets[0]!.receive({ type: "ready" });
      sockets[0]!.receive({ type: "badge", count: 7 });
      expect(setBadge).toHaveBeenCalledWith(7);
      const harness = makeHarness({ notify: runtime.legacy });
      const payload = { threadId: "thread-1000-1", title: "App: Briefing", body: "Run completed", kind: "done", session };
      await expect(harness.invoke("notify", payload)).resolves.toEqual({ ok: true });
      expect(nativeNotifications.show).toHaveBeenCalledOnce();
      nativeNotifications.click?.();
      expect(open).toHaveBeenCalledExactlyOnceWith({ target: { type: "thread", threadId: payload.threadId }, session });
      await expect(harness.invoke("notify", { ...payload, threadId: "thread_managed" })).rejects.toThrow("invalid request");
      await expect(harness.invoke("notify", { ...payload, threadId: "chat_canonical" })).rejects.toThrow("invalid request");
      authGeneration++;
      await expect(harness.invoke("notify", payload)).resolves.toEqual({ ok: true });
      nativeNotifications.click?.();
      expect(nativeNotifications.show).toHaveBeenCalledOnce();
      expect(open).toHaveBeenCalledOnce();
    } finally { runtime.dispose(); vi.unstubAllGlobals(); }
  });

  // Visual QA 15:59: a renderer's 401 (e.g. an operation an older platform lacks) is a report, not proof; main confirms
  // with the platform before dropping the session. Fault: the renderer's report dropping a valid session directly.
  it("routes the renderer's session-expired report through main's confirmation", async () => {
    const harness = makeHarness();
    await expect(harness.invoke("auth:session-expired")).resolves.toEqual({ ok: true });
    expect(harness.ctx.auth.confirmSessionExpired).toHaveBeenCalledTimes(1);
    expect(harness.ctx.auth.expireSession).not.toHaveBeenCalled();
  });

  // t22n P2: the user's 'Sign in again' after main reported a rejected sign-in drops the credential (profile kept).
  it("auth:reauthenticate drops the session for a fresh sign-in", async () => {
    const harness = makeHarness();
    await expect(harness.invoke("auth:reauthenticate")).resolves.toEqual({ ok: true });
    expect(harness.ctx.auth.expireSession).toHaveBeenCalledTimes(1);
  });

  it("returns a generic error when handler implementations throw raw errors", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.auth.signOut).mockRejectedValue(
      new Error("EACCES: permission denied, unlink '/home/user/.matrix/credential.json'"),
    );

    await expect(harness.invoke("auth:sign-out")).rejects.toThrow("internal error");
    await expect(harness.invoke("auth:sign-out")).rejects.not.toThrow("/home/user");
    expect(console.warn).toHaveBeenCalledWith(
      "[ipc] handler for auth:sign-out failed:",
      "EACCES: permission denied, unlink '/home/user/.matrix/credential.json'",
    );
  });

  it("keeps malformed requests generic", async () => {
    const harness = makeHarness();

    await expect(harness.invoke("shell:open-external", { url: "file:///tmp/secret" })).rejects.toThrow(
      "invalid request",
    );
  });

  // Hamed 16:2x: This computer is named after its device when that means something. Main reads the host name once, at
  // registration, and gives the renderer only its allowed characters (the device sign-in's rule).
  // Faults detected: no device name for the local computer; a raw host name with control characters reaching the page.
  it("returns this computer's host name, read once at registration and reduced to its allowed characters", async () => {
    const harness = makeHarness({ deviceName: "Hamed-MacBook-Pro.local\u0007" });
    await expect(harness.invoke("app:get-device-name")).resolves.toEqual({ deviceName: "Hamed-MacBook-Pro.local" });
    await expect(makeHarness({ deviceName: "\u0000" }).invoke("app:get-device-name")).resolves.toEqual({ deviceName: "" });
  });

  it("returns the trusted native app version", async () => {
    const getAppVersion = vi.fn(() => "1.4.0-canary.2");
    const harness = makeHarness({ getAppVersion });

    await expect(harness.invoke("app:get-version")).resolves.toEqual({
      version: "1.4.0-canary.2",
      source: null,
      channel: "stable",
    });
    expect(getAppVersion).toHaveBeenCalledOnce();
  });

  it("returns no dev-run label unless the main process configured one", async () => {
    await expect(makeHarness().invoke("app:get-dev-run")).resolves.toBeNull();
  });

  it("returns the validated dev-run label and rejects malformed payloads", async () => {
    const summary = { label: "PR #3314", sha: "abc123def456", branch: "feat/x", platformOrigin: "https://pr-3314-preview.matrix-os.com", apiOrigin: null };
    await expect(makeHarness({ getDevRunSummary: async () => summary }).invoke("app:get-dev-run")).resolves.toEqual(summary);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(makeHarness({ getDevRunSummary: async () => ({ ...summary, label: "x".repeat(81) }) }).invoke("app:get-dev-run"))
      .rejects.toThrow("internal error");
    warn.mockRestore();
  });

  it("reports the build channel so prerelease builds can quiet advisory notices", async () => {
    const harness = makeHarness({ desktopChannel: "canary" });
    await expect(harness.invoke("app:get-version")).resolves.toMatchObject({ channel: "canary" });
  });

  it("captures and validates build provenance when handlers register", async () => {
    const source = { commit: "b".repeat(40), ancestors: ["a".repeat(40)] };
    const harness = makeHarness({ buildSource: source });
    source.commit = "c".repeat(40);
    await expect(harness.invoke("app:get-version")).resolves.toEqual({
      version: "1.4.0-canary.2", source: { commit: "b".repeat(40), ancestors: ["a".repeat(40)] }, channel: "stable",
    });
    expect(() => makeHarness({ buildSource: { commit: "unknown", ancestors: [] } })).toThrow();
  });

  it("resolves Support identity through the trusted main-process client", async () => {
    const fetchSupportIdentity = vi.fn(async () => ({
      status: "verified" as const,
      distinctId: "user_alice",
      identityHash: "ab".repeat(32),
    }));
    const harness = makeHarness({ fetchSupportIdentity });

    await expect(harness.invoke("support:get-identity")).resolves.toEqual({
      status: "verified",
      distinctId: "user_alice",
      identityHash: "ab".repeat(32),
    });
    expect(fetchSupportIdentity).toHaveBeenCalledOnce();
  });

  it("acknowledges renderer analytics flush without accepting payload data", async () => {
    const completeAnalyticsFlush = vi.fn();
    const harness = makeHarness({ completeAnalyticsFlush });

    await expect(harness.invoke("analytics:flush-complete")).resolves.toEqual({ ok: true });
    expect(completeAnalyticsFlush).toHaveBeenCalledOnce();
    await expect(harness.invoke("analytics:flush-complete", { event: "private" }))
      .rejects.toThrow("invalid request");
  });

  it("returns the public embed unavailable error when embed open fails", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.embeds.open).mockRejectedValue(new Error("native view unavailable"));

    await expect(
      harness.invoke("embed:open", {
        kind: "app",
        slug: "workspace",
        bounds: { x: 0, y: 0, width: 640, height: 480 },
      }),
    ).rejects.toThrow("embed unavailable");
  });

  it.each([
    {
      factor: 1.5,
      expected: { x: 360, y: 57, width: 920, height: 764, cornerRadius: 18 },
    },
    {
      factor: 0.8,
      expected: { x: 192, y: 30, width: 490, height: 407, cornerRadius: 10 },
    },
  ])("converts embed bounds at $factor zoom to native view coordinates", async ({
    factor,
    expected,
  }) => {
    const harness = makeHarness();
    const sender = { getZoomFactor: vi.fn(() => factor), setZoomFactor: vi.fn() };
    vi.mocked(harness.ctx.embeds.setBounds).mockReturnValue(true);

    await expect(
      harness.invoke(
        "embed:set-bounds",
        {
          embedId: "embed-1",
          bounds: { x: 240, y: 38, width: 613, height: 509, cornerRadius: 12 },
        },
        { sender },
      ),
    ).resolves.toEqual({ ok: true });
    expect(harness.ctx.embeds.setBounds).toHaveBeenCalledWith("embed-1", expected);
  });

  it("converts initial embed bounds from renderer CSS pixels to native view coordinates", async () => {
    const harness = makeHarness();
    const sender = { getZoomFactor: vi.fn(() => 1.5), setZoomFactor: vi.fn() };
    vi.mocked(harness.ctx.embeds.open).mockResolvedValue({
      embedId: "embed-1",
      state: "loading",
    });

    await expect(
      harness.invoke(
        "embed:open",
        {
          kind: "hosted-shell",
          bounds: { x: 240, y: 38, width: 613, height: 509 },
          active: true,
        },
        { sender },
      ),
    ).resolves.toEqual({ embedId: "embed-1", state: "loading" });
    expect(harness.ctx.embeds.open).toHaveBeenCalledWith({
      kind: "hosted-shell",
      bounds: { x: 360, y: 57, width: 920, height: 764 },
      active: true,
    });
  });

  it("captures and detaches an embed through one validated IPC operation", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.embeds.deactivate).mockResolvedValue({
      ok: true,
      snapshotDataUrl: "data:image/jpeg;base64,c25hcHNob3Q=",
    });

    await expect(harness.invoke("embed:deactivate", { embedId: "embed-1" })).resolves.toEqual({
      ok: true,
      snapshotDataUrl: "data:image/jpeg;base64,c25hcHNob3Q=",
    });
    expect(harness.ctx.embeds.deactivate).toHaveBeenCalledWith("embed-1");
  });

  it("routes Browser embeds with only the validated tunnel URL fields", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.embeds.open).mockResolvedValue({
      embedId: "embed-browser",
      state: "loading",
    });

    await expect(harness.invoke("embed:open", {
      kind: "browser",
      url: "http://127.0.0.1:3000/dashboard",
      bounds: { x: 20, y: 30, width: 640, height: 480 },
      active: false,
    })).resolves.toEqual({ embedId: "embed-browser", state: "loading" });
    expect(harness.ctx.embeds.open).toHaveBeenCalledWith({
      kind: "browser",
      url: "http://127.0.0.1:3000/dashboard",
      bounds: { x: 20, y: 30, width: 640, height: 480 },
      active: false,
    });
  });

  it("routes an exact shared-app target without owner launch fields", async () => {
    const harness = makeHarness();
    const target = {
      scopeId: "10000000-0000-4000-8000-000000000001",
      runtimeId: "runtime_owner",
      organizationId: "org_matrix",
      authorityGeneration: 2,
      appId: "team-tracker",
      catalogId: "30000000-0000-4000-8000-000000000001",
      readinessId: "40000000-0000-4000-8000-000000000001",
      registrationIncarnation: "a".repeat(64),
      buildId: "b".repeat(64),
      shareRevision: "7",
      owner: { actorId: "user_owner", displayName: "Nima" },
    };
    vi.mocked(harness.ctx.embeds.open).mockResolvedValue({ embedId: "shared-1", state: "loading" });

    await expect(harness.invoke("embed:open", {
      kind: "shared-app",
      target,
      bounds: { x: 20, y: 30, width: 640, height: 480 },
      active: true,
    })).resolves.toEqual({ embedId: "shared-1", state: "loading" });
    expect(harness.ctx.embeds.open).toHaveBeenCalledWith({
      kind: "shared-app",
      target,
      bounds: { x: 20, y: 30, width: 640, height: 480 },
      active: true,
    });
  });

  it("returns a failed retry-auth result when embed retry throws", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.embeds.retryAuth).mockRejectedValue(new Error("handoff unavailable"));

    await expect(harness.invoke("embed:retry-auth", { embedId: "embed-1" })).resolves.toEqual({
      ok: false,
    });
    expect(console.warn).toHaveBeenCalledWith("[ipc] embed:retry-auth failed:", "handoff unavailable");
  });

  it("waits for the trusted core to suspend native embeds", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.embeds.suspendAll).mockReturnValue(true);

    await expect(harness.invoke("embed:suspend-all")).resolves.toEqual({ ok: true });
    expect(harness.ctx.embeds.suspendAll).toHaveBeenCalledOnce();
  });

  it("reloads an existing embed through the trusted core", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.embeds.reload).mockResolvedValue(true);

    await expect(harness.invoke("embed:reload", { embedId: "embed-1" })).resolves.toEqual({
      ok: true,
    });
    expect(harness.ctx.embeds.reload).toHaveBeenCalledWith("embed-1");
  });

  it("starts a user-requested check and returns the resulting updater snapshot", async () => {
    const checkUpdate = vi.fn(async () => ({
      status: "downloading" as const,
      version: "1.3.0",
      progress: 4,
    }));
    const harness = makeHarness({ checkUpdate });

    await expect(harness.invoke("update:check")).resolves.toEqual({
      status: "downloading",
      version: "1.3.0",
      progress: 4,
    });
    expect(checkUpdate).toHaveBeenCalledOnce();
  });

  it("exposes typed update state and performs the user-authorized install", async () => {
    const getUpdateSnapshot = vi.fn(() => ({
      status: "ready" as const,
      version: "1.2.3",
      progress: 100,
      release: {
        version: "1.2.3",
        notes: "## Improved\n\n- Faster updates",
      },
    }));
    const installUpdate = vi.fn(() => true);
    const harness = makeHarness({ getUpdateSnapshot, installUpdate });

    await expect(harness.invoke("update:get-state")).resolves.toEqual({
      status: "ready",
      version: "1.2.3",
      progress: 100,
      release: {
        version: "1.2.3",
        notes: "## Improved\n\n- Faster updates",
      },
    });
    await expect(harness.invoke("update:install")).resolves.toEqual({ ok: true });
  });

  it("returns the current release once and acknowledges it through a bounded version", async () => {
    const release = {
      version: "1.2.3",
      releaseDate: "2026-08-11T09:00:00.000Z",
      notes: "## New\n\n- Automatic desktop updates",
    };
    const getWhatsNew = vi.fn(async () => ({ release, shouldOpen: true }));
    const acknowledgeWhatsNew = vi.fn(async () => undefined);
    const harness = makeHarness({ getWhatsNew, acknowledgeWhatsNew });

    await expect(harness.invoke("update:get-whats-new")).resolves.toEqual({
      release,
      shouldOpen: true,
    });
    await expect(
      harness.invoke("update:acknowledge-whats-new", { version: "1.2.3" }),
    ).resolves.toEqual({ ok: true });
  });

  it("returns the runtime summary through a strict trusted-core IPC channel", async () => {
    const summary = {
      runtime: {
        id: "rt_primary",
        label: "Primary",
        status: "available",
      },
      capabilities: [
        {
          id: "codingAgentsRuntimeSummary",
          enabled: true,
        },
      ],
      providers: [],
      projects: {
        items: [],
        hasMore: false,
        limit: 20,
      },
      activeThreads: {
        items: [],
        hasMore: false,
        limit: 20,
      },
      terminalWorkspaces: {
        items: [],
        limit: 20,
        hasMore: false,
      },
      recentActivity: {
        items: [],
        limit: 20,
        hasMore: false,
      },
      limits: {
        maxPromptBytes: 16384,
        maxAttachmentCount: 8,
        maxTerminalInputBytes: 8192,
        maxListItems: 20,
      },
      serverTime: "2026-07-06T00:00:00.000Z",
    };
    const fetchRuntimeSummary = vi.fn().mockResolvedValue(summary);
    const harness = makeHarness({ fetchRuntimeSummary } as Partial<HandlerContext>);

    const result = await harness.invoke("runtime:get-summary");
    expect(result).toMatchObject(summary);
    expect(result).toMatchObject({
      attentionThreads: { items: [], hasMore: false, limit: 20 },
      previewSessions: { items: [], hasMore: false, limit: 50 },
    });
    expect(fetchRuntimeSummary).toHaveBeenCalledWith();
  });

  it("maps runtime summary failures to a generic IPC error", async () => {
    const fetchRuntimeSummary = vi
      .fn()
      .mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:4000"));
    const harness = makeHarness({ fetchRuntimeSummary } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-summary")).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:get-summary")).rejects.not.toThrow("10.0.0.5");
  });

  it("routes Hermes setup through strict trusted-core IPC handlers", async () => {
    const configuration = {
      config: {},
      defaults: {},
      fields: {},
      categoryOrder: [],
    };
    const environment = {
      OPENAI_API_KEY: {
        is_set: false,
        description: "OpenAI API key",
        category: "Providers",
        is_password: true,
        tools: ["hermes"],
        advanced: false,
        channel_managed: false,
        provider: "openai",
        provider_label: "OpenAI",
      },
    };
    const handlers = {
      fetchHermesConfiguration: vi.fn().mockResolvedValue(configuration),
      fetchHermesEnvironment: vi.fn().mockResolvedValue(environment),
      updateHermesConfiguration: vi.fn().mockResolvedValue({ ok: true }),
      setHermesCredential: vi.fn().mockResolvedValue({ ok: true }),
      removeHermesCredential: vi.fn().mockResolvedValue({ ok: true }),
    };
    const harness = makeHarness(handlers as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-hermes-configuration")).resolves.toEqual(configuration);
    await expect(harness.invoke("runtime:get-hermes-environment")).resolves.toEqual(environment);
    await expect(harness.invoke("runtime:update-hermes-configuration", {
      changes: [{ path: "general.model", value: "openai/gpt-5" }],
    })).resolves.toEqual({ ok: true });
    await expect(harness.invoke("runtime:set-hermes-credential", {
      key: "OPENAI_API_KEY",
      value: "secret",
    })).resolves.toEqual({ ok: true });
    await expect(harness.invoke("runtime:remove-hermes-credential", {
      key: "OPENAI_API_KEY",
    })).resolves.toEqual({ ok: true });
    expect(handlers.setHermesCredential).toHaveBeenCalledWith({
      key: "OPENAI_API_KEY",
      value: "secret",
    });
    await expect(harness.invoke("runtime:set-hermes-credential", {
      key: "OPENAI_API_KEY",
      value: "secret",
      bearerToken: "leak",
    })).rejects.toThrow("invalid request");
  });

  it("DT-001 returns a project workspace through strict trusted-core IPC", async () => {
    const workspace = {
      project: {
        id: "matrix-os",
        label: "Matrix OS",
        status: "available",
        taskCount: 1,
        threadCount: 0,
        attentionCount: 0,
      },
      tasks: { items: [], hasMore: false, limit: 100 },
      projectThreads: { items: [], hasMore: false, limit: 100 },
      taskThreads: { items: [], hasMore: false, limit: 100 },
      updatedAt: "2026-07-10T12:00:00.000Z",
    };
    const fetchProjectWorkspace = vi.fn().mockResolvedValue(workspace);
    const harness = makeHarness({ fetchProjectWorkspace } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-project-workspace", {
      projectId: "matrix-os",
    })).resolves.toEqual(workspace);
    expect(fetchProjectWorkspace).toHaveBeenCalledWith({ projectId: "matrix-os" });
    await expect(harness.invoke("runtime:get-project-workspace", {
      projectId: "matrix-os",
      bearerToken: "secret",
    })).rejects.toThrow("invalid request");
  });

  it("SEC-003 maps project workspace failures to a generic IPC error", async () => {
    const fetchProjectWorkspace = vi
      .fn()
      .mockRejectedValue(new Error("read failed at /home/matrix/private with token secret"));
    const harness = makeHarness({ fetchProjectWorkspace } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-project-workspace", {
      projectId: "matrix-os",
    })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:get-project-workspace", {
      projectId: "matrix-os",
    })).rejects.not.toThrow("/home/matrix");
  });

  it("returns coding agent review summaries through a strict trusted-core IPC channel", async () => {
    const reviews = {
      items: [
        {
          id: "rev_desktop_1",
          projectId: "matrix-os",
          worktreeId: "wt_abc123def456",
          status: "reviewing",
          pullRequestNumber: 757,
          round: 1,
          maxRounds: 3,
          reviewer: "codex",
          implementer: "claude",
          findings: { total: 1, high: 0, medium: 1, low: 0 },
          updatedAt: "2026-07-06T00:00:00.000Z",
        },
      ],
      hasMore: false,
      limit: 50,
    };
    const fetchReviewSummaries = vi.fn().mockResolvedValue(reviews);
    const harness = makeHarness({ fetchReviewSummaries } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-reviews")).resolves.toEqual(reviews);
    await expect(harness.invoke("runtime:get-reviews", { cursor: "rev_desktop_1" })).resolves.toEqual(reviews);
    expect(fetchReviewSummaries).toHaveBeenNthCalledWith(1, {});
    expect(fetchReviewSummaries).toHaveBeenNthCalledWith(2, { cursor: "rev_desktop_1" });
  });

  it("maps review summary failures to a generic IPC error", async () => {
    const fetchReviewSummaries = vi
      .fn()
      .mockRejectedValue(new Error("Postgres failed at /home/matrix/home"));
    const harness = makeHarness({ fetchReviewSummaries } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-reviews")).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:get-reviews")).rejects.not.toThrow("/home/matrix");
  });

  it("returns a coding agent review snapshot through a strict trusted-core IPC channel", async () => {
    const snapshot = {
      review: {
        id: "rev_desktop_1",
        projectId: "matrix-os",
        worktreeId: "wt_abc123def456",
        status: "reviewing",
        pullRequestNumber: 757,
        round: 1,
        maxRounds: 3,
        reviewer: "codex",
        implementer: "claude",
        findings: { total: 1, high: 1, medium: 0, low: 0 },
        updatedAt: "2026-07-06T00:00:00.000Z",
      },
      files: {
        items: [
          {
            path: "packages/gateway/src/coding-agents/routes.ts",
            status: "modified",
            additions: 0,
            deletions: 0,
            partial: true,
            hunks: [],
            findings: [
              {
                id: "HIGH-1",
                severity: "high",
                line: 42,
                summary: "Validate ownership before returning snapshots.",
              },
            ],
          },
        ],
        hasMore: false,
        limit: 100,
      },
      partial: true,
      updatedAt: "2026-07-06T00:00:00.000Z",
    };
    const fetchReviewSnapshot = vi.fn().mockResolvedValue(snapshot);
    const harness = makeHarness({ fetchReviewSnapshot } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-review-snapshot", { reviewId: "rev_desktop_1" })).resolves.toEqual(snapshot);
    expect(fetchReviewSnapshot).toHaveBeenCalledWith({ reviewId: "rev_desktop_1" });
  });

  it("maps review snapshot failures to a generic IPC error", async () => {
    const fetchReviewSnapshot = vi
      .fn()
      .mockRejectedValue(new Error("Postgres failed at /home/matrix/home with token secret"));
    const harness = makeHarness({ fetchReviewSnapshot } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-review-snapshot", { reviewId: "rev_desktop_1" })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:get-review-snapshot", { reviewId: "rev_desktop_1" })).rejects.not.toThrow("/home/matrix");
  });

  it("returns coding agent file browse entries through a strict trusted-core IPC channel", async () => {
    const browse = {
      directory: {
        path: "packages",
        kind: "directory",
        updatedAt: "2026-07-06T00:03:00.000Z",
      },
      entries: {
        items: [
          {
            path: "packages/gateway",
            kind: "directory",
            updatedAt: "2026-07-06T00:03:00.000Z",
          },
        ],
        hasMore: false,
        limit: 20,
      },
    };
    const fetchFileBrowse = vi.fn().mockResolvedValue(browse);
    const harness = makeHarness({ fetchFileBrowse } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:browse-files", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
      limit: 20,
    })).resolves.toEqual(browse);
    expect(fetchFileBrowse).toHaveBeenCalledWith({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
      limit: 20,
    });
  });

  it("maps file browse failures to a generic IPC error", async () => {
    const fetchFileBrowse = vi
      .fn()
      .mockRejectedValue(new Error("EACCES: /home/matrix/home/projects/private token"));
    const harness = makeHarness({ fetchFileBrowse } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:browse-files", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
    })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:browse-files", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
    })).rejects.not.toThrow("/home/matrix");
  });

  it("returns coding agent file search results through a strict trusted-core IPC channel", async () => {
    const search = {
      matches: {
        items: [
          {
            path: "packages/gateway/src/coding-agents/routes.ts",
            kind: "file",
            sizeBytes: 37,
            updatedAt: "2026-07-06T00:03:00.000Z",
          },
        ],
        hasMore: false,
        limit: 20,
      },
    };
    const fetchFileSearch = vi.fn().mockResolvedValue(search);
    const harness = makeHarness({ fetchFileSearch } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:search-files", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
      query: "routes",
      limit: 20,
    })).resolves.toEqual(search);
    expect(fetchFileSearch).toHaveBeenCalledWith({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages",
      query: "routes",
      limit: 20,
    });
  });

  it("maps file search failures to a generic IPC error", async () => {
    const fetchFileSearch = vi
      .fn()
      .mockRejectedValue(new Error("search failed in /home/matrix/home/projects/private token"));
    const harness = makeHarness({ fetchFileSearch } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:search-files", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      query: "routes",
    })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:search-files", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      query: "routes",
    })).rejects.not.toThrow("/home/matrix");
  });

  it("returns coding agent file content through a strict trusted-core IPC channel", async () => {
    const file = {
      metadata: {
        path: "packages/gateway/src/coding-agents/routes.ts",
        kind: "file",
        sizeBytes: 37,
        etag: "sha256_desktop_file",
        updatedAt: "2026-07-06T00:03:00.000Z",
      },
      content: "export const safeRoute = true;\n",
      encoding: "utf8",
      truncated: false,
      limitBytes: 65536,
    };
    const fetchFileContent = vi.fn().mockResolvedValue(file);
    const harness = makeHarness({ fetchFileContent } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-file-content", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
    })).resolves.toEqual(file);
    expect(fetchFileContent).toHaveBeenCalledWith({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
    });
  });

  it("maps file content failures to a generic IPC error", async () => {
    const fetchFileContent = vi
      .fn()
      .mockRejectedValue(new Error("EACCES: /home/matrix/home/projects/private token"));
    const harness = makeHarness({ fetchFileContent } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-file-content", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
    })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:get-file-content", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
    })).rejects.not.toThrow("/home/matrix");
  });

  it("saves coding agent file content through a strict trusted-core IPC channel", async () => {
    const saved = {
      metadata: {
        path: "packages/gateway/src/coding-agents/routes.ts",
        kind: "file",
        sizeBytes: 38,
        etag: "sha256_desktop_file_next",
        updatedAt: "2026-07-06T00:04:00.000Z",
      },
      encoding: "utf8",
      writtenBytes: 38,
    };
    const saveFileContent = vi.fn().mockResolvedValue(saved);
    const harness = makeHarness({ saveFileContent } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:save-file-content", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
      content: "export const safeRoute = false;\n",
      encoding: "utf8",
      baseEtag: "sha256_desktop_file",
      clientRequestId: "req_desktop_file_save",
    })).resolves.toEqual(saved);
    expect(saveFileContent).toHaveBeenCalledWith({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
      content: "export const safeRoute = false;\n",
      encoding: "utf8",
      baseEtag: "sha256_desktop_file",
      clientRequestId: "req_desktop_file_save",
    });
  });

  it("maps file save failures to a generic IPC error", async () => {
    const saveFileContent = vi
      .fn()
      .mockRejectedValue(new Error("EACCES: /home/matrix/home/projects/private token"));
    const harness = makeHarness({ saveFileContent } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:save-file-content", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
      content: "export const safeRoute = false;\n",
      encoding: "utf8",
      baseEtag: "sha256_desktop_file",
      clientRequestId: "req_desktop_file_save",
    })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:save-file-content", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      path: "packages/gateway/src/coding-agents/routes.ts",
      content: "export const safeRoute = false;\n",
      encoding: "utf8",
      baseEtag: "sha256_desktop_file",
      clientRequestId: "req_desktop_file_save",
    })).rejects.not.toThrow("/home/matrix");
  });

  it("prepares a source-control commit through a strict trusted-core IPC channel", async () => {
    const prepared = {
      status: "committed",
      commitSha: "0123456789abcdef0123456789abcdef01234567",
      branch: "feature/review-fix",
      changedFileCount: 1,
      safeMessage: "Changes were committed.",
    };
    const prepareSourceCommit = vi.fn().mockResolvedValue(prepared);
    const harness = makeHarness({ prepareSourceCommit } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:prepare-source-commit", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      message: "fix: update reviewed files",
      paths: ["packages/gateway/src/coding-agents/routes.ts"],
      clientRequestId: "req_desktop_prepare_commit",
    })).resolves.toEqual(prepared);
    expect(prepareSourceCommit).toHaveBeenCalledWith({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      message: "fix: update reviewed files",
      paths: ["packages/gateway/src/coding-agents/routes.ts"],
      clientRequestId: "req_desktop_prepare_commit",
    });
  });

  it("maps source-control commit failures to a generic IPC error", async () => {
    const prepareSourceCommit = vi
      .fn()
      .mockRejectedValue(new Error("git failed in /home/matrix/home/projects/private token"));
    const harness = makeHarness({ prepareSourceCommit } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:prepare-source-commit", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      message: "fix: update reviewed files",
      paths: ["packages/gateway/src/coding-agents/routes.ts"],
      clientRequestId: "req_desktop_prepare_commit",
    })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:prepare-source-commit", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      message: "fix: update reviewed files",
      paths: ["packages/gateway/src/coding-agents/routes.ts"],
      clientRequestId: "req_desktop_prepare_commit",
    })).rejects.not.toThrow("/home/matrix");
  });

  it("creates a source-control pull request through a strict trusted-core IPC channel", async () => {
    const pullRequest = {
      status: "created",
      number: 808,
      url: "https://github.com/HamedMP/matrix-os/pull/808",
      headBranch: "feature/review-fix",
      baseBranch: "main",
      safeMessage: "Pull request is ready for review.",
    };
    const createSourcePullRequest = vi.fn().mockResolvedValue(pullRequest);
    const harness = makeHarness({ createSourcePullRequest } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:create-source-pull-request", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      title: "fix: apply review updates for PR #758",
      body: "Review updates are ready.",
      clientRequestId: "req_desktop_create_pr",
    })).resolves.toEqual(pullRequest);
    expect(createSourcePullRequest).toHaveBeenCalledWith({
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      title: "fix: apply review updates for PR #758",
      body: "Review updates are ready.",
      clientRequestId: "req_desktop_create_pr",
    });
  });

  it("maps source-control pull request failures to a generic IPC error", async () => {
    const createSourcePullRequest = vi
      .fn()
      .mockRejectedValue(new Error("gh failed in /home/matrix/home/projects/private token"));
    const harness = makeHarness({ createSourcePullRequest } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:create-source-pull-request", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      title: "fix: apply review updates for PR #758",
      body: "Review updates are ready.",
      clientRequestId: "req_desktop_create_pr",
    })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:create-source-pull-request", {
      projectId: "matrix-os",
      worktreeId: "wt_abc123def456",
      title: "fix: apply review updates for PR #758",
      body: "Review updates are ready.",
      clientRequestId: "req_desktop_create_pr",
    })).rejects.not.toThrow("/home/matrix");
  });

  it("returns a coding agent thread snapshot through a strict trusted-core IPC channel", async () => {
    const snapshot = {
      thread: {
        id: "thread_desktop_1",
        providerId: "codex",
        title: "Fix desktop notifications",
        status: "waiting_for_approval",
        attention: "approval_required",
        createdAt: "2026-07-06T00:00:00.000Z",
        updatedAt: "2026-07-06T00:01:00.000Z",
      },
      events: {
        items: [
          {
            type: "approval.requested",
            eventId: "evt_approval_1",
            threadId: "thread_desktop_1",
            occurredAt: "2026-07-06T00:01:00.000Z",
            approval: {
              approvalId: "appr_desktop_1",
              threadId: "thread_desktop_1",
              actionKind: "command",
              risk: "medium",
              title: "Run tests",
              safeDescription: "Run the focused desktop tests.",
              allowedDecisions: ["approve", "decline"],
              correlationId: "corr_desktop_1",
            },
          },
        ],
        hasMore: false,
        limit: 200,
      },
    };
    const fetchThreadSnapshot = vi.fn().mockResolvedValue(snapshot);
    const harness = makeHarness({ fetchThreadSnapshot } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-thread-snapshot", { threadId: "thread_desktop_1" })).resolves.toEqual(snapshot);
    expect(fetchThreadSnapshot).toHaveBeenCalledWith({ threadId: "thread_desktop_1" });
  });

  it("maps thread snapshot failures to a generic IPC error", async () => {
    const fetchThreadSnapshot = vi
      .fn()
      .mockRejectedValue(new Error("provider failed at /home/matrix/home with token secret"));
    const harness = makeHarness({ fetchThreadSnapshot } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:get-thread-snapshot", { threadId: "thread_desktop_1" })).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:get-thread-snapshot", { threadId: "thread_desktop_1" })).rejects.not.toThrow("/home/matrix");
  });

  it("subscribes and unsubscribes desktop thread streams through trusted-core IPC", async () => {
    const subscribeThreadEvents = vi.fn().mockResolvedValue(undefined);
    const unsubscribeThreadEvents = vi.fn();
    const harness = makeHarness({
      subscribeThreadEvents,
      unsubscribeThreadEvents,
    } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:subscribe-thread-events", {
      threadId: "thread_desktop_1",
      cursor: "evt_approval_1",
    })).resolves.toEqual({ ok: true });
    await expect(harness.invoke("runtime:unsubscribe-thread-events", {
      threadId: "thread_desktop_1",
    })).resolves.toEqual({ ok: true });

    expect(subscribeThreadEvents).toHaveBeenCalledWith({
      threadId: "thread_desktop_1",
      cursor: "evt_approval_1",
    });
    expect(unsubscribeThreadEvents).toHaveBeenCalledWith({
      threadId: "thread_desktop_1",
    });
    await expect(harness.invoke("runtime:subscribe-thread-events", {
      threadId: "../secret",
    })).rejects.toThrow("invalid request");
  });

  it("submits approval decisions through trusted-core IPC without exposing credentials", async () => {
    const snapshot = {
      thread: {
        id: "thread_desktop_1",
        providerId: "codex",
        title: "Fix desktop notifications",
        status: "running",
        attention: "none",
        createdAt: "2026-07-06T00:00:00.000Z",
        updatedAt: "2026-07-06T00:02:00.000Z",
      },
      events: {
        items: [
          {
            type: "approval.resolved",
            eventId: "evt_approval_2",
            threadId: "thread_desktop_1",
            occurredAt: "2026-07-06T00:02:00.000Z",
            approvalId: "appr_desktop_1",
            decision: "approve",
          },
        ],
        hasMore: false,
        limit: 200,
      },
    };
    const submitApprovalDecision = vi.fn().mockResolvedValue(snapshot);
    const harness = makeHarness({ submitApprovalDecision } as Partial<HandlerContext>);
    const request = {
      threadId: "thread_desktop_1",
      approvalId: "appr_desktop_1",
      decision: "approve",
      correlationId: "corr_desktop_1",
      clientRequestId: "req_desktop_1",
    };

    await expect(harness.invoke("runtime:submit-approval-decision", request)).resolves.toEqual(snapshot);
    expect(submitApprovalDecision).toHaveBeenCalledWith(request);
    await expect(harness.invoke("runtime:submit-approval-decision", {
      ...request,
      providerToken: "secret",
    })).rejects.toThrow("invalid request");
  });

  it("maps approval decision failures to a generic IPC error", async () => {
    const submitApprovalDecision = vi
      .fn()
      .mockRejectedValue(new Error("provider approval failed at /home/matrix/home with token secret"));
    const harness = makeHarness({ submitApprovalDecision } as Partial<HandlerContext>);
    const request = {
      threadId: "thread_desktop_1",
      approvalId: "appr_desktop_1",
      decision: "approve",
      correlationId: "corr_desktop_1",
      clientRequestId: "req_desktop_1",
    };

    await expect(harness.invoke("runtime:submit-approval-decision", request)).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:submit-approval-decision", request)).rejects.not.toThrow("/home/matrix");
  });

  it("submits input answers through trusted-core IPC without exposing credentials", async () => {
    const snapshot = {
      thread: {
        id: "thread_desktop_1",
        providerId: "codex",
        title: "Fix desktop notifications",
        status: "running",
        attention: "none",
        createdAt: "2026-07-06T00:00:00.000Z",
        updatedAt: "2026-07-06T00:03:00.000Z",
      },
      events: {
        items: [
          {
            type: "user_input.answered",
            eventId: "evt_input_2",
            threadId: "thread_desktop_1",
            occurredAt: "2026-07-06T00:03:00.000Z",
            requestId: "req_input_desktop_1",
            correlationId: "corr_input_desktop_1",
          },
        ],
        hasMore: false,
        limit: 200,
      },
    };
    const submitInputAnswer = vi.fn().mockResolvedValue(snapshot);
    const harness = makeHarness({ submitInputAnswer } as Partial<HandlerContext>);
    const request = {
      threadId: "thread_desktop_1",
      inputRequestId: "req_input_desktop_1",
      answer: "Run the focused desktop test.",
      correlationId: "corr_input_desktop_1",
      clientRequestId: "req_desktop_1",
    };

    await expect(harness.invoke("runtime:submit-input-answer", request)).resolves.toEqual(snapshot);
    expect(submitInputAnswer).toHaveBeenCalledWith(request);
    await expect(harness.invoke("runtime:submit-input-answer", {
      ...request,
      providerToken: "secret",
    })).rejects.toThrow("invalid request");
  });

  it("maps input answer failures to a generic IPC error", async () => {
    const submitInputAnswer = vi
      .fn()
      .mockRejectedValue(new Error("provider input failed at /home/matrix/home with token secret"));
    const harness = makeHarness({ submitInputAnswer } as Partial<HandlerContext>);
    const request = {
      threadId: "thread_desktop_1",
      inputRequestId: "req_input_desktop_1",
      answer: "Run the focused desktop test.",
      correlationId: "corr_input_desktop_1",
      clientRequestId: "req_desktop_1",
    };

    await expect(harness.invoke("runtime:submit-input-answer", request)).rejects.toThrow("internal error");
    await expect(harness.invoke("runtime:submit-input-answer", request)).rejects.not.toThrow("/home/matrix");
  });

  it("creates agent threads through trusted-core IPC without exposing credentials", async () => {
    const snapshot = {
      thread: {
        id: "thread_desktop_1",
        providerId: "codex",
        title: "Summarize the failing checks",
        status: "queued",
        attention: "none",
        createdAt: "2026-07-06T00:00:00.000Z",
        updatedAt: "2026-07-06T00:00:00.000Z",
      },
      events: {
        items: [],
        hasMore: false,
        limit: 200,
      },
    };
    const createAgentThread = vi.fn().mockResolvedValue(snapshot);
    const harness = makeHarness({ createAgentThread } as Partial<HandlerContext>);
    const request = {
      providerId: "codex",
      prompt: "Summarize the failing checks",
      mode: "default",
      approvalPolicy: "on_request",
      sandboxMode: "workspace_write",
      clientRequestId: "req_desktop_1",
    };

    await expect(harness.invoke("runtime:create-thread", request)).resolves.toEqual({
      ok: true,
      snapshot,
    });
    expect(createAgentThread).toHaveBeenCalledWith(request);
  });

  it("maps agent thread create failures to a safe typed IPC result", async () => {
    const createAgentThread = vi
      .fn()
      .mockRejectedValue(new Error("provider failed on /home/matrix/workspace with token secret"));
    const harness = makeHarness({ createAgentThread } as Partial<HandlerContext>);

    await expect(harness.invoke("runtime:create-thread", {
      providerId: "codex",
      prompt: "Summarize the failing checks",
      clientRequestId: "req_desktop_1",
    })).resolves.toEqual({
      ok: false,
      error: {
        code: "thread_create_server",
        safeMessage: "Something went wrong. Please try again.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    });
  });

  it("preserves a safe offline reason across the agent thread IPC boundary", async () => {
    const createAgentThread = vi.fn().mockRejectedValue(new AppError("offline", {
      cause: new TypeError("fetch failed for https://private-runtime.test"),
    }));
    const harness = makeHarness({ createAgentThread } as Partial<HandlerContext>);

    const result = await harness.invoke("runtime:create-thread", {
      providerId: "codex",
      prompt: "Summarize the failing checks",
      clientRequestId: "req_desktop_1",
    });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "thread_create_offline",
        safeMessage: "Can't reach Matrix OS. Check your connection.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/private-runtime|provider/i);
  });

  it("creates same-thread turns through trusted-core IPC without exposing credentials", async () => {
    const result = {
      ok: false as const,
      error: {
        code: "thread_busy" as const,
        safeMessage: "This conversation is already running. Wait for it to finish and try again.",
        retryable: true,
        recoveryActions: ["retry" as const],
      },
    };
    const createAgentTurn = vi.fn().mockResolvedValue(result);
    const harness = makeHarness({ createAgentTurn } as Partial<HandlerContext>);
    const request = {
      threadId: "thread_desktop_1",
      message: "Continue with the focused tests.",
      clientRequestId: "req_desktop_turn_1",
    };

    await expect(harness.invoke("runtime:create-turn", request)).resolves.toEqual(result);
    expect(createAgentTurn).toHaveBeenCalledWith(request);
    await expect(harness.invoke("runtime:create-turn", {
      ...request,
      providerToken: "secret",
    })).rejects.toThrow("invalid request");
  });

  it("applies app:set-zoom to the sender webContents and echoes the factor", async () => {
    const harness = makeHarness();
    const sender = { getZoomFactor: vi.fn(() => 1), setZoomFactor: vi.fn() };

    await expect(harness.invoke("app:set-zoom", { factor: 1.3 }, { sender })).resolves.toEqual({
      factor: 1.3,
    });
    expect(sender.setZoomFactor).toHaveBeenCalledWith(1.3);
  });

  it("rejects out-of-range app:set-zoom factors before touching webContents", async () => {
    const harness = makeHarness();
    const sender = { getZoomFactor: vi.fn(() => 1), setZoomFactor: vi.fn() };

    await expect(harness.invoke("app:set-zoom", { factor: 2.5 }, { sender })).rejects.toThrow(
      "invalid request",
    );
    await expect(harness.invoke("app:set-zoom", { factor: 0.2 }, { sender })).rejects.toThrow(
      "invalid request",
    );
    expect(sender.setZoomFactor).not.toHaveBeenCalled();
  });

  it("returns the clamped current factor from app:get-zoom", async () => {
    const harness = makeHarness();
    const sender = { getZoomFactor: vi.fn(() => 1.4), setZoomFactor: vi.fn() };

    await expect(harness.invoke("app:get-zoom", {}, { sender })).resolves.toEqual({ factor: 1.4 });

    sender.getZoomFactor.mockReturnValue(5);
    await expect(harness.invoke("app:get-zoom", {}, { sender })).resolves.toEqual({ factor: 2 });
  });

  it("marks the main renderer ready for installed-app actions only from the main window", async () => {
    const trustedWindow = (url: string) => {
      const mainFrame = {};
      return { isDestroyed: () => false, webContents: { isDestroyed: () => false, getURL: () => url, mainFrame } };
    };
    const main = trustedWindow("file:///renderer/index.html");
    const terminal = trustedWindow("file:///renderer/index.html?window=terminal");
    const authorizeSender = createSenderPolicy({ mainWindow: () => main, terminalWindow: () => terminal,
      mainUrl: main.webContents.getURL(), terminalUrl: terminal.webContents.getURL() });
    const gate = createMainWindowActionGate({ hasMainWindow: () => true, authority: () => ({ runtimeSlot: "primary", authGeneration: 1 }),
      reopenMainWindow: async () => undefined, showMainWindow: vi.fn() });
    const harness = makeHarness({ authorizeSender, nativeActionsReady: gate.rendererReady });
    const from = (win: typeof main, frame: unknown = win.webContents.mainFrame) => ({ sender: win.webContents, senderFrame: frame });

    await expect(harness.invoke("window:native-actions-ready", {}, from(terminal))).rejects.toThrow("invalid request");
    await expect(harness.invoke("window:native-actions-ready", {}, from(main, {}))).rejects.toThrow("invalid request");
    await expect(harness.invoke("window:native-actions-ready", {}, {})).rejects.toThrow("invalid request");
    await expect(harness.invoke("window:native-actions-ready", { ready: true }, from(main))).rejects.toThrow("invalid request");
    expect(gate.isReady()).toBe(false);
    await expect(harness.invoke("window:native-actions-ready", {}, from(main))).resolves.toEqual({ ok: true });
    expect(gate.isReady()).toBe(true);
  });

  it("toggles the native window maximize state", async () => {
    const harness = makeHarness();

    await expect(harness.invoke("window:toggle-maximize")).resolves.toEqual({ ok: true });
    expect(harness.ctx.toggleWindowMaximize).toHaveBeenCalledOnce();
  });

  it("reports native fullscreen only to the trusted main renderer", async () => {
    const mainFrame = {};
    const sender = { isDestroyed: () => false, mainFrame, getURL: () => "file:///renderer/index.html" };
    const authorizeSender = createSenderPolicy({
      mainWindow: () => ({ isDestroyed: () => false, webContents: sender }),
      terminalWindow: () => null, mainUrl: sender.getURL(), terminalUrl: "file:///renderer/index.html?window=terminal",
    });
    const getWindowFullscreen = vi.fn(() => true);
    const harness = makeHarness({ authorizeSender, getWindowFullscreen });
    await expect(harness.invoke("window:get-fullscreen", {}, { sender, senderFrame: {} })).rejects.toThrow("invalid request");
    await expect(harness.invoke("window:get-fullscreen", { fullscreen: false }, { sender, senderFrame: mainFrame })).rejects.toThrow("invalid request");
    expect(getWindowFullscreen).not.toHaveBeenCalled();
    await expect(harness.invoke("window:get-fullscreen", {}, { sender, senderFrame: mainFrame })).resolves.toEqual({ fullscreen: true });
  });

  // Hamed 2026-12-13: a collapsed Studio sidebar keeps only the close light. Faults caught: an unvalidated mode
  // reaching the window, and the drawn close light not closing the window.
  it("switches the macOS traffic lights and closes the window for Studio's compact chrome", async () => {
    const harness = makeHarness();
    const setTrafficLights = vi.fn();
    const closeWindow = vi.fn();
    Object.assign(harness.ctx, { setTrafficLights, closeWindow });

    await expect(harness.invoke("window:set-traffic-lights", { mode: "close-only" })).resolves.toEqual({ ok: true });
    await expect(harness.invoke("window:set-traffic-lights", { mode: "hidden" } as never)).rejects.toThrow();
    await expect(harness.invoke("window:close")).resolves.toEqual({ ok: true });
    expect(setTrafficLights.mock.calls).toEqual([["close-only"]]);
    expect(closeWindow).toHaveBeenCalledOnce();
  });

  it("applies validated Windows control colors to the native overlay", async () => {
    const harness = makeHarness();
    const colors = { color: "#fafafa", symbolColor: "#242323" };

    await expect(harness.invoke("window:set-titlebar-overlay", colors)).resolves.toEqual({ ok: true });
    expect(harness.ctx.setTitlebarOverlay).toHaveBeenCalledWith(colors);
    await expect(harness.invoke("window:set-titlebar-overlay", { ...colors, color: "red;unsafe" }))
      .rejects.toThrow("invalid request");
    expect(harness.ctx.setTitlebarOverlay).toHaveBeenCalledOnce();
  });

  it("degrades zoom channels to the default when the event has no usable sender", async () => {
    const harness = makeHarness();

    await expect(harness.invoke("app:get-zoom", {})).resolves.toEqual({ factor: 1 });
    await expect(harness.invoke("app:set-zoom", { factor: 0.8 })).resolves.toEqual({ factor: 0.8 });
  });
});

describe("registerIpcHandlers sender authorization", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("rejects an unauthorized sender before validating or running the handler", async () => {
    const authorizeSender = vi.fn((_event: unknown, channel: string) => channel !== "auth:sign-out");
    const harness = makeHarness({ authorizeSender });
    const event = { sender: {}, senderFrame: {} };

    await expect(harness.invoke("auth:sign-out", {}, event)).rejects.toThrow("invalid request");
    expect(harness.ctx.auth.signOut).not.toHaveBeenCalled();
    // The raw request goes to the policy too: some channels are allowed only for certain requests.
    expect(authorizeSender).toHaveBeenCalledWith(event, "auth:sign-out", {});
  });

  it("opens the Terminal window and focuses the main window through their channels", async () => {
    const harness = makeHarness();
    await expect(harness.invoke("terminal-window:open")).resolves.toEqual({ ok: true });
    expect(harness.ctx.openTerminalWindow).toHaveBeenCalledTimes(1);
    await expect(harness.invoke("terminal-window:focus-main")).resolves.toEqual({ ok: true });
    expect(harness.ctx.focusMainWindow).toHaveBeenCalledTimes(1);
    await expect(harness.invoke("terminal-window:focus-main", { to: "settings" })).resolves.toEqual({ ok: true });
    expect(harness.ctx.focusMainWindow).toHaveBeenLastCalledWith("settings");
    await expect(harness.invoke("terminal-window:focus-main", { to: "files" })).rejects.toThrow("invalid request");
  });

  it("refuses to register without window services", () => {
    expect(() => makeHarness({ authorizeSender: undefined as never })).toThrow("window services unavailable");
  });

  it("refuses to register without the title bar overlay service", () => {
    expect(() => makeHarness({ setTitlebarOverlay: undefined as never })).toThrow("window services unavailable");
  });
  it("serves keyboard shortcut snapshots and changes from the shortcut service", async () => {
    const harness = makeHarness();
    const overrides = { version: 1, overrides: { "app.close": ["Cmd+Shift+W"] } };

    await expect(harness.invoke("shortcuts:get")).resolves.toEqual(SHORTCUT_SNAPSHOT);
    await expect(harness.invoke("shortcuts:set", { overrides })).resolves.toEqual(SHORTCUT_SNAPSHOT);
    expect(harness.ctx.shortcuts.set).toHaveBeenCalledWith(overrides);
  });

  it("keeps rejected keyboard shortcut changes generic", async () => {
    const harness = makeHarness();
    vi.mocked(harness.ctx.shortcuts.set).mockRejectedValue(new Error("invalid request"));
    await expect(harness.invoke("shortcuts:set", { overrides: { version: 1, overrides: { "app.close": ["Cmd+C"] } } }))
      .rejects.toThrow(/^invalid request$/);
    await expect(harness.invoke("shortcuts:set", { overrides: { version: 2, overrides: {} } }))
      .rejects.toThrow(/^invalid request$/);
    expect(harness.ctx.shortcuts.set).toHaveBeenCalledTimes(1);
  });

  it("starts and stops shortcut recording on the sender webContents only", async () => {
    const harness = makeHarness();
    const sender = { setIgnoreMenuShortcuts: vi.fn(), isDestroyed: vi.fn(() => false) };

    await expect(harness.invoke("shortcuts:set-recording", { recording: true }, { sender })).resolves.toEqual({ ok: true });
    expect(harness.ctx.shortcuts.setRecording).toHaveBeenCalledWith(sender, true);
    await expect(harness.invoke("shortcuts:set-recording", { recording: true }, {})).rejects.toThrow(/^invalid request$/);
    expect(harness.ctx.shortcuts.setRecording).toHaveBeenCalledTimes(1);
  });

  it("sets Terminal key claims for the sender web contents only", async () => {
    const harness = makeHarness();
    const sender = { id: 1 };
    await expect(harness.invoke("shortcuts:set-terminal-claims", { bindings: ["Ctrl+Shift+Left"] }, { sender }))
      .resolves.toEqual({ ok: true });
    expect(harness.ctx.shortcuts.setTerminalClaims).toHaveBeenCalledWith(sender, ["Ctrl+Shift+Left"]);
    await expect(harness.invoke("shortcuts:set-terminal-claims", { bindings: [] }, {})).rejects.toThrow(/^invalid request$/);
    await expect(harness.invoke("shortcuts:set-terminal-claims", { bindings: ["Ctrl+Shift+ArrowLeft"] }, { sender }))
      .rejects.toThrow(/^invalid request$/);
    expect(harness.ctx.shortcuts.setTerminalClaims).toHaveBeenCalledTimes(1);
  });

  it("refuses Terminal key claims from a sender the policy rejects", async () => {
    const authorizeSender = vi.fn((_event: unknown, channel: string) => channel !== "shortcuts:set-terminal-claims");
    const harness = makeHarness({ authorizeSender });
    await expect(harness.invoke("shortcuts:set-terminal-claims", { bindings: ["Ctrl+Shift+Left"] }, { sender: {} }))
      .rejects.toThrow(/^invalid request$/);
    expect(harness.ctx.shortcuts.setTerminalClaims).not.toHaveBeenCalled();
  });

  it("refuses to register without the shortcut service", () => {
    expect(() => makeHarness({ shortcuts: undefined as never })).toThrow("shortcut service unavailable");
  });
});
