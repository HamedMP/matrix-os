// @vitest-environment jsdom

import { createElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computerIdentityStore, useComputerIdentityDetails, type ComputerIdentityClient } from "@matrix-os/ui/studio";
import {
  unwireConnectionEvents,
  useConnection,
  wireConnectionEvents,
} from "@desktop/renderer/src/stores/connection";
import { closeDesktopCollaborationSessions } from "@desktop/renderer/src/lib/collaboration";
import { useBoard } from "@desktop/renderer/src/stores/board";
import { clearDraftChats, useDraftChat } from "@desktop/renderer/src/stores/draft-chat";
import { desktopQueryClient } from "@desktop/renderer/src/lib/query-client";
import { registerActiveNotesController } from "@desktop/renderer/src/features/notes/notes-controller";
import { captureRuntimeGeneration } from "@desktop/renderer/src/stores/runtime-generation";
import type { InvokeResponse } from "../../desktop/src/shared/ipc-contract";
import { seedDesktopApps } from "./apps-query-test-utils";

type Listener = (payload: unknown) => void;

beforeEach(() => {
  clearDraftChats();
  useConnection.setState({
    status: "loading",
    handle: null,
    platformHost: "",
    runtimeSlot: "primary",
    authGeneration: 0,
    api: null,
  });
});

afterEach(() => {
  cleanup();
  computerIdentityStore.setKnown([]);
  computerIdentityStore.reset();
  unwireConnectionEvents();
  vi.restoreAllMocks();
});

describe("auth refresh with computer identity observers", () => {
  const computerId = "computer:primary";
  const fallbackName = "Fixture workstation";
  const coreSession = { signedIn: true, handle: "operator", userId: "user_fixture", platformHost: "https://platform.test", runtimeSlot: "primary", authGeneration: 7 } as const;

  function showShell() {
    function ShellState() {
      const status = useConnection((state) => state.status);
      const computer = useComputerIdentityDetails(computerId, fallbackName);
      return createElement("p", {}, status === "signed-in" ? `${computer.name}${computer.editable ? " (editable)" : ""}` : status);
    }
    render(createElement(ShellState));
  }

  it("publishes authoritative sign-in to later subscribers even when an earlier subscriber throws", async () => {
    let status: InvokeResponse<"auth:status"> = coreSession;
    window.operator = { invoke: vi.fn(async () => status), on: vi.fn() };
    const unsubscribe = useConnection.subscribe((next) => {
      if (next.status === "signed-in") throw new Error("fixture subscriber failure");
    });
    const startGeneration = captureRuntimeGeneration();
    try {
      showShell();
      await act(() => useConnection.getState().refresh());
      expect(screen.getByText(fallbackName)).toBeTruthy();
      expect(useConnection.getState()).toMatchObject({ status: "signed-in", userId: coreSession.userId, runtimeSlot: "primary", authGeneration: 7, api: expect.any(Object) });
      expect(captureRuntimeGeneration()).toBe(startGeneration + 1);

      status = { signedIn: false, platformHost: coreSession.platformHost, runtimeSlot: "primary", authGeneration: 8 };
      await act(() => useConnection.getState().refresh());
      expect(screen.getByText("signed-out")).toBeTruthy();
      expect(useConnection.getState()).toMatchObject({ status: "signed-out", userId: null, authGeneration: 8, api: null });
      expect(captureRuntimeGeneration()).toBe(startGeneration + 2);
    } finally {
      unsubscribe();
    }
  });

  it("keeps an accepted session mounted when a later auth status IPC call rejects", async () => {
    const invoke = vi.fn().mockResolvedValueOnce(coreSession).mockRejectedValueOnce(new Error("fixture transport interruption"));
    window.operator = { invoke, on: vi.fn() };
    showShell();
    await act(() => useConnection.getState().refresh());
    const generation = captureRuntimeGeneration();
    const api = useConnection.getState().api;
    await act(() => useConnection.getState().refresh());
    expect(screen.getByText(fallbackName)).toBeTruthy();
    expect(useConnection.getState()).toMatchObject({ status: "signed-in", userId: coreSession.userId, authGeneration: 7, api });
    expect(captureRuntimeGeneration()).toBe(generation);
  });

  it("ignores an older signed-in snapshot that resolves after authoritative sign-out", async () => {
    let finish!: (value: InvokeResponse<"auth:status">) => void;
    const stopped = { signedIn: false, platformHost: coreSession.platformHost, runtimeSlot: "primary", authGeneration: 8 };
    const invoke = vi.fn()
      .mockResolvedValueOnce(coreSession)
      .mockImplementationOnce(() => new Promise<InvokeResponse<"auth:status">>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(stopped);
    window.operator = { invoke, on: vi.fn() };
    showShell();
    await act(() => useConnection.getState().refresh());
    const stale = useConnection.getState().refresh();
    await act(() => useConnection.getState().refresh());
    expect(screen.getByText("signed-out")).toBeTruthy();
    const generation = captureRuntimeGeneration();
    await act(async () => { finish(coreSession); await stale; });
    expect(screen.getByText("signed-out")).toBeTruthy();
    expect(useConnection.getState()).toMatchObject({ status: "signed-out", userId: null, authGeneration: 8, api: null });
    expect(captureRuntimeGeneration()).toBe(generation);
  });

  it("discards auth status already in flight when explicit sign-out completes", async () => {
    let finish!: (value: InvokeResponse<"auth:status">) => void;
    const invoke = vi.fn().mockResolvedValueOnce(coreSession)
      .mockImplementationOnce(() => new Promise<InvokeResponse<"auth:status">>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ ok: true });
    window.operator = { invoke, on: vi.fn() };
    showShell();
    await act(() => useConnection.getState().refresh());
    const stale = useConnection.getState().refresh();
    await act(() => useConnection.getState().signOut());
    await act(async () => { finish(coreSession); await stale; });
    expect(screen.getByText("signed-out")).toBeTruthy();
    expect(useConnection.getState()).toMatchObject({ status: "signed-out", userId: null, api: null });
  });

  it("reports denial for the current API but ignores a delayed denial from the previous runtime", async () => {
    let finish!: (response: Response) => void;
    const invoke = vi.fn().mockResolvedValueOnce(coreSession)
      .mockResolvedValueOnce({ ...coreSession, runtimeSlot: "owned-7", authGeneration: 8 })
      .mockResolvedValue({ ok: true });
    window.operator = { invoke, on: vi.fn() };
    const fetch = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    try {
      await useConnection.getState().refresh();
      const stale = useConnection.getState().api!.get("/api/projects", { omitErrorBody: true }).catch((error: unknown) => error);
      await useConnection.getState().refresh();
      finish(new Response(null, { status: 401 }));
      await stale;
      expect(invoke).not.toHaveBeenCalledWith("auth:session-expired", {});
      await expect(useConnection.getState().api!.get("/api/projects", { omitErrorBody: true })).rejects.toBeDefined();
      expect(invoke).toHaveBeenCalledWith("auth:session-expired", {});
    } finally { vi.unstubAllGlobals(); }
  });

  it("delivers an identity update to the shell after another identity observer throws", async () => {
    window.operator = { invoke: vi.fn(async () => coreSession), on: vi.fn() };
    const stopBroken = computerIdentityStore.subscribe(() => { throw new Error("fixture identity observer failure"); });
    try {
      showShell();
      await act(() => useConnection.getState().refresh());
      act(() => computerIdentityStore.setKnown([{ id: computerId, name: "Updated workstation" }]));
      expect(screen.getByText("Updated workstation")).toBeTruthy();
      expect(useConnection.getState().status).toBe("signed-in");
    } finally {
      stopBroken();
    }
  });

  it("keeps defaults and disables identity edits when the authenticated SDK lacks computers", async () => {
    window.operator = { invoke: vi.fn(async () => coreSession), on: vi.fn() };
    // Simulate an older renderer dependency whose SDK object predates the namespace.
    const legacyClient = {} as ComputerIdentityClient;
    const unsubscribe = useConnection.subscribe((next) => {
      if (next.status === "signed-in") computerIdentityStore.bind(() => legacyClient, {});
    });
    try {
      showShell();
      await act(async () => {
        await useConnection.getState().refresh();
        await computerIdentityStore.refresh();
      });
      expect(useConnection.getState().status).toBe("signed-in");
      await expect(computerIdentityStore.setName(computerId, "New name")).resolves.toMatchObject({ ok: false });
      await expect(computerIdentityStore.setTheme("plants")).resolves.toMatchObject({ ok: false });
      expect(screen.getByText(fallbackName, { exact: true })).toBeTruthy();
    } finally {
      unsubscribe();
    }
  });
});

describe("connection event wiring", () => {
  it("flushes dirty native Notes before replacing the selected runtime credential", async () => {
    const order: string[] = [];
    const unregister = registerActiveNotesController({
      flush: async () => {
        order.push("flush-notes");
        return true;
      },
    });
    window.operator = {
      invoke: vi.fn(async (channel: string) => {
        order.push(channel);
        if (channel === "auth:status") {
          return {
            signedIn: true,
            handle: "neo",
            platformHost: "https://app.matrix-os.com",
            runtimeSlot: "preview",
            authGeneration: 2,
          };
        }
        return {};
      }),
      on: vi.fn(),
    };

    try {
      await useConnection.getState().selectRuntime("preview");
      expect(order.slice(0, 2)).toEqual(["flush-notes", "runtime:select"]);
    } finally {
      unregister();
    }
  });

  it("keeps the authenticated session active when dirty native Notes cannot save", async () => {
    const unregister = registerActiveNotesController({ flush: async () => false });
    const invoke = vi.fn(async () => ({}));
    window.operator = { invoke, on: vi.fn() };

    try {
      await expect(useConnection.getState().signOut()).rejects.toThrow("notes_save_failed");
      expect(invoke).not.toHaveBeenCalledWith("auth:sign-out", {});
    } finally {
      unregister();
    }
  });

  it("clears unsent drafts when an auth event replaces the identity", async () => {
    const listeners = new Map<string, Listener>();
    useConnection.setState({
      status: "signed-in",
      handle: "old-owner",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      authGeneration: 1,
    });
    useDraftChat.getState().setDraft("matrix-os", {
      providerId: "codex",
      mode: "default",
      sandboxMode: "workspace_write",
      prompt: "private draft from old-owner",
      projectId: "matrix-os",
    });
    window.operator = {
      invoke: vi.fn(async () => ({
        signedIn: true,
        handle: "new-owner",
        platformHost: "https://platform.test",
        runtimeSlot: "primary",
        authGeneration: 2,
      })),
      on: vi.fn((channel: string, callback: Listener) => {
        listeners.set(channel, callback);
        return () => listeners.delete(channel);
      }),
    };

    wireConnectionEvents();
    listeners.get("auth:changed")?.({});

    await vi.waitFor(() => {
      expect(useConnection.getState().handle).toBe("new-owner");
    });
    expect(useDraftChat.getState().draftFor("matrix-os")).toBeNull();
  });

  it("keeps the previous desktop state intact until the trusted runtime switch succeeds", async () => {
    useBoard.setState({ projects: [{ slug: "old", name: "Old" }], activeProjectSlug: "old" });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === "runtime:select") {
        expect(useBoard.getState()).toMatchObject({
          projects: [{ slug: "old", name: "Old" }],
          activeProjectSlug: "old",
        });
      }
      if (channel === "auth:status") {
        return {
          signedIn: true,
          handle: "neo-preview",
          platformHost: "https://app.matrix-os.com",
          runtimeSlot: "preview",
          authGeneration: 2,
        };
      }
      return {};
    });
    window.operator = { invoke, on: vi.fn() };

    await useConnection.getState().selectRuntime("preview");

    expect(invoke).toHaveBeenCalledWith("runtime:select", { slot: "preview" });
    expect(useBoard.getState()).toMatchObject({ projects: [], activeProjectSlug: null });
    expect(useConnection.getState().runtimeSlot).toBe("preview");
    // The post-switch refresh publishes the replacement session's snapshot.
    expect(useConnection.getState().authGeneration).toBe(2);
  });

  it("suppresses runtime event refreshes until the switch has reconciled", async () => {
    const listeners = new Map<string, Listener>();
    let resolveSelect!: (value: unknown) => void;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === "runtime:select") {
        return new Promise((resolve) => {
          resolveSelect = resolve;
        });
      }
      if (channel === "auth:status") {
        return {
          signedIn: true,
          handle: "neo-review",
          platformHost: "https://app.matrix-os.com",
          runtimeSlot: "review",
          authGeneration: 2,
        };
      }
      return {};
    });
    window.operator = {
      invoke,
      on: vi.fn((channel: string, callback: Listener) => {
        listeners.set(channel, callback);
        return () => {
          listeners.delete(channel);
        };
      }),
    };
    wireConnectionEvents();
    useBoard.setState({ projects: [{ slug: "old", name: "Old" }], activeProjectSlug: "old" });

    const pending = useConnection.getState().selectRuntime("review");
    // The trusted core emits runtime:changed before the invoke resolves; the
    // wired listener must not publish the new slot before reconciliation.
    listeners.get("runtime:changed")?.({ slot: "review" });
    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalledWith("auth:status", {});
    expect(useConnection.getState().runtimeSlot).toBe("primary");
    expect(useBoard.getState()).toMatchObject({ projects: [{ slug: "old", name: "Old" }] });

    resolveSelect({});
    await pending;

    expect(useBoard.getState()).toMatchObject({ projects: [], activeProjectSlug: null });
    expect(useConnection.getState().runtimeSlot).toBe("review");
    expect(useConnection.getState().authGeneration).toBe(2);
  });

  it("invalidates the previous API before publishing a switched runtime slot", async () => {
    const previousApi = { get: vi.fn(), post: vi.fn(), baseUrl: "https://old.test" };
    useConnection.setState({
      status: "signed-in",
      handle: "neo",
      platformHost: "https://app.matrix-os.com",
      runtimeSlot: "primary",
      authGeneration: 1,
      api: previousApi as never,
    });
    let resolveStatus!: (value: {
      signedIn: boolean;
      handle: string;
      platformHost: string;
      runtimeSlot: string;
      authGeneration: number;
    }) => void;
    const invoke = vi.fn(async (channel: string) => {
      if (channel === "runtime:select") return {};
      if (channel === "auth:status") {
        return new Promise((resolve) => {
          resolveStatus = resolve;
        });
      }
      return {};
    });
    window.operator = { invoke, on: vi.fn() };

    const pending = useConnection.getState().selectRuntime("preview");
    await vi.waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("auth:status", {});
    });

    expect(useConnection.getState()).toMatchObject({
      runtimeSlot: "preview",
      api: null,
    });

    resolveStatus({
      signedIn: true,
      handle: "neo",
      platformHost: "https://app.matrix-os.com",
      runtimeSlot: "preview",
      authGeneration: 2,
    });
    await pending;

    expect(useConnection.getState().api).not.toBeNull();
    expect(useConnection.getState().api).not.toBe(previousApi);
  });

  it("preserves desktop state and the selected slot when the runtime switch fails", async () => {
    useBoard.setState({ projects: [{ slug: "old", name: "Old" }], activeProjectSlug: "old" });
    const invoke = vi.fn(async (channel: string) => {
      if (channel === "runtime:select") throw new Error("switch failed");
      if (channel === "auth:status") {
        return {
          signedIn: true,
          handle: "neo",
          platformHost: "https://app.matrix-os.com",
          runtimeSlot: "primary",
          authGeneration: 1,
        };
      }
      return {};
    });
    window.operator = { invoke, on: vi.fn() };

    await expect(useConnection.getState().selectRuntime("preview")).rejects.toThrow();

    expect(useBoard.getState()).toMatchObject({
      projects: [{ slug: "old", name: "Old" }],
      activeProjectSlug: "old",
    });
    expect(useConnection.getState().runtimeSlot).toBe("primary");
  });

  it("exposes the trusted-core auth generation on refresh", async () => {
    window.operator = {
      invoke: vi.fn(async () => ({
        signedIn: true,
        handle: "neo",
        platformHost: "https://app.matrix-os.com",
        runtimeSlot: "primary",
        authGeneration: 7,
      })),
      on: vi.fn(),
    };

    await useConnection.getState().refresh();

    expect(useConnection.getState().authGeneration).toBe(7);
  });

  it("publishes the authenticated Clerk identity and clears it on sign-out", async () => {
    window.operator = {
      invoke: vi.fn(async () => ({
        signedIn: true,
        handle: "neo",
        userId: "user_2abcDEF",
        email: "neo@example.com",
        platformHost: "https://app.matrix-os.com",
        runtimeSlot: "primary",
        authGeneration: 1,
      })),
      on: vi.fn(),
    };

    await useConnection.getState().refresh();

    expect(useConnection.getState()).toMatchObject({
      userId: "user_2abcDEF",
      email: "neo@example.com",
    });

    window.operator.invoke = vi.fn(async () => ({
      signedIn: false,
      platformHost: "https://app.matrix-os.com",
      runtimeSlot: "primary",
      authGeneration: 2,
    }));
    await useConnection.getState().refresh();

    expect(useConnection.getState()).toMatchObject({ userId: null, email: null });
  });

  it("recovers from an initial auth status failure instead of staying loading", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.operator = {
      invoke: vi.fn().mockRejectedValue(new Error("ipc unavailable")),
      on: vi.fn(),
    };

    await useConnection.getState().refresh();

    expect(useConnection.getState().status).toBe("signed-out");
    expect(useConnection.getState().api).toBeNull();
    expect(warn).toHaveBeenCalledWith("[connection] failed to refresh auth status:", "ipc unavailable");
  });

  it("clears app catalog state when the core confirms sign-out", async () => {
    useConnection.setState({ status: "signed-in", handle: "old-owner" });
    seedDesktopApps([{ slug: "private-app", name: "Private app" }]);
    window.operator = {
      invoke: vi.fn().mockResolvedValue({ signedIn: false, runtimeSlot: "primary", platformHost: "https://platform.test", authGeneration: 1 }),
      on: vi.fn(),
    };

    await useConnection.getState().refresh();

    expect(desktopQueryClient.getQueryCache().getAll()).toEqual([]);
  });

  it("unwires auth and runtime listeners so tests can reinitialize the bridge", async () => {
    // One channel carries several listeners, so collect them all rather than keeping the last.
    const listeners = new Map<string, Listener[]>();
    const fire = async (channel: string) => {
      for (const callback of listeners.get(channel) ?? []) callback({});
      await Promise.resolve();
    };
    const invoke = vi.fn().mockResolvedValue({
      signedIn: false,
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
    });
    window.operator = {
      invoke,
      on: vi.fn((channel: string, callback: Listener) => {
        listeners.set(channel, [...(listeners.get(channel) ?? []), callback]);
        return () => {
          const rest = (listeners.get(channel) ?? []).filter((entry) => entry !== callback);
          if (rest.length === 0) listeners.delete(channel);
          else listeners.set(channel, rest);
        };
      }),
    };

    wireConnectionEvents();

    // Ending direct collaboration sessions on an authentication change is the point of this
    // listener, so require the handler itself rather than a count a removal would simply lower.
    expect(listeners.get("auth:changed")).toContain(closeDesktopCollaborationSessions);

    await fire("auth:changed");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(listeners.has("auth:changed")).toBe(true);
    expect(listeners.has("runtime:changed")).toBe(true);

    unwireConnectionEvents();

    expect(listeners.has("auth:changed")).toBe(false);
    expect(listeners.has("runtime:changed")).toBe(false);

    wireConnectionEvents();

    // Rewiring must restore every listener, including the collaboration cleanup.
    expect(listeners.get("auth:changed")).toContain(closeDesktopCollaborationSessions);

    await fire("runtime:changed");
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
