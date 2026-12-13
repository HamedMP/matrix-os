// @vitest-environment jsdom
import React, { useEffect, useRef, useState } from "react";
import { join } from "node:path";
import { Hono, type Context } from "hono";
import type { UpgradeWebSocket, WSEvents, WSContext } from "hono/ws";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader, type TerminalWorkspace } from "@matrix-os/contracts";
import { TerminalRuntimeSocketClient } from "../../packages/terminal-runtime/src/socket-client.js";
import { TerminalRuntimeSocketServer } from "../../packages/terminal-runtime/src/socket-server.js";
import { registerStudioBuiltins } from "@matrix-os/ui/studio";
import DesktopViewHost from "@desktop/renderer/src/features/studio/DesktopViewHost";
import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";
import { useNativeDesktopMode } from "@desktop/renderer/src/stores/native-desktop-mode";
import type { ActiveAttachment, AttachManager } from "@desktop/renderer/src/features/terminal/attach-manager";
import { bindDesktopStudioHost } from "@desktop/renderer/src/features/studio/desktop-studio-host";
import { useDesktopStudioGate } from "@desktop/renderer/src/features/studio/use-desktop-studio-flags";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { invoke } from "@desktop/renderer/src/lib/operator";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { useTerminalAgentEvents } from "@desktop/renderer/src/stores/terminal-agent-events";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "@desktop/shared/request-session";
import { createTerminalLiveOwnership } from "../../packages/gateway/src/terminal-live-ownership.js";
import { registerTerminalWebSocketRoutes } from "../../packages/gateway/src/server/terminal-ws-routes.js";
import { createTerminalWorkspaceRoutes, createTerminalWorkspaceProjectAdmission } from "../../packages/gateway/src/shell/workspace-routes.js";
import { createTerminalEventHub } from "../../packages/gateway/src/terminal-agent/events.js";
import { createTerminalSeenStore } from "../../packages/gateway/src/terminal-agent/seen-store.js";
import { registerTerminalEventWebSocket } from "../../packages/gateway/src/terminal-agent/events-ws.js";
import { hostedHerdrFixture, hostedHerdrFixtureOwner as authority, hostedHerdrFixturePane as pane } from "../helpers/hosted-herdr-fixture.js";

// The hosted Herdr pane must bypass Zellij. jsdom cannot resolve the native Zellij WASM asset.
vi.mock("../../packages/terminal-runtime/src/native-scroll-bridge.js", () => ({
  prepareNativeScrollPlugin: () => { throw new Error("Unexpected Zellij plugin launch"); },
  queryNativeScroll: () => { throw new Error("Unexpected Zellij scroll query"); },
}));

// A pre-existing Herdr pane has no managed Chat session or harness launch in this fixture.
vi.mock("../../packages/gateway/src/agent-session-manager.js", () => ({
  hasActiveWorkspaceSessionForTerminalRef: () => false,
}));

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(), onEvent: vi.fn(() => () => undefined) }));

// jsdom replaces xterm drawing while the pane uses the actual AttachManager and ShellSocket.
vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({
  default: function MountedTerminal({ sessionName, active, attachManager }: {
    sessionName: string; active: boolean; attachManager: AttachManager;
  }) {
    const [paint, setPaint] = useState("");
    const attachment = useRef<ActiveAttachment | null>(null);
    useEffect(() => {
      if (!active) return;
      attachment.current = attachManager.attach(sessionName, {
        onState: () => undefined,
        onOutput: (bytes) => setPaint(String(bytes)),
        onGap: () => undefined,
        onExit: () => undefined,
      });
      return () => {
        attachment.current = null;
        attachManager.detachActive();
      };
    }, [active, attachManager, sessionName]);
    return <><output aria-label="Terminal output">{paint}</output>
      <button type="button" onClick={() => attachment.current?.write("pwd\n")}>Send terminal input</button></>;
  },
}));

const origin = "https://studio-herdr.fixture.invalid";
const runtimeSlot = "primary";
const target = { ownerId: authority.ownerId, machineId: "fixture-machine", runtimeSlot };
const generation = 9;
const requestSession = desktopRequestSessionKey({ runtimeSlot, authGeneration: generation });
const expectedTarget = encodeChatExpectedTargetHeader(target);

it.each(["delayed inventory", "failed inventory", "scoped event gap", "classic chrome"] as const)(
  "keeps the original adopted Codex pane guarded through %s", async (scenario) => {
  await hostedHerdrFixture(async ({ root, create, calls, input, changeBirth }) => {
    const socketPath = join(root, "matrix", "terminal-runtime.sock");
    const workspaceId = `tws_${"1".repeat(32)}`;
    const tabId = `tt_${"2".repeat(32)}`;
    const time = new Date().toISOString();
    const ordinary: TerminalWorkspace = { scope: "main", id: workspaceId, status: "running",
      canonicalSize: { cols: 120, rows: 36 }, revision: 1, createdAt: time, updatedAt: time,
      tabs: [{ workspaceId, id: tabId, name: "Ordinary shell", cwd: "", status: "running",
        accessScope: "owner", revision: 1, order: 0, createdAt: time, updatedAt: time }],
    };
    let ordinaryStatus: "idle" | "working" | "blocked" | "done" = "idle";
    const server = new TerminalRuntimeSocketServer({
      socketPath, runtime: { listWorkspaces: async () => [ordinary] } as never, hostedHerdr: { authority, adoption: create() },
    });
    await server.start();
    const runtime = new TerminalRuntimeSocketClient({ socketPath });
    const hostedHerdr = { authority, runtimeIdentity: { machineId: target.machineId, runtimeSlot }, runtime };
    const app = new Hono();
    const getPrincipal = () => ({ source: "jwt" as const, userId: authority.ownerId });
    const terminalRuntimeOwnerIds = [authority.ownerId];
    const preGap = Promise.withResolvers<void>();
    const postGap = Promise.withResolvers<void>();
    let eventReadGate: Promise<void> | null = null;
    let gatedReads = 0;
    const seen = createTerminalSeenStore({ path: null });
    const hub = createTerminalEventHub({
      runtime, status: { list: async () => new Map([[`${workspaceId}:${tabId}`, {
        ref: { workspaceId, tabId }, status: ordinaryStatus, reportedAt: time,
      }]]) } as never,
      autoStart: false, seen,
      async listAdopted() {
        const gate = eventReadGate;
        if (gate) {
          gatedReads++;
          await gate;
        }
        return runtime.listAdoptedHerdr(authority);
      },
    });
    const sockets: MountedSocket[] = [];
    const activeEvents = () => sockets.filter(({ url, readyState }) => url.pathname === "/ws/terminal/events" && readyState === 1);
    const peers = new Map<number, WSEvents>();
    let holdAdoptedSnapshot = true;
    let failInventory = false;
    const pendingInventory = Promise.withResolvers<void>();
    const upgradeWebSocket = ((createEvents: (c: Context) => WSEvents) => (c: Context) => {
      peers.set(Number(c.req.header("x-test-socket")), createEvents(c));
      return c.text("upgrade");
    }) as UpgradeWebSocket;
    class MountedSocket {
      readonly url: URL;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      heldSnapshot: Record<string, unknown> | null = null;
      readonly backlog = { bufferedAmount: 0 };
      missed = 0;
      private remote: WSEvents | undefined;
      private peer = {
        send: (text: string) => {
          if (this.url.pathname === "/ws/terminal/events") {
            const frame = JSON.parse(text);
            if (frame.type === "missed") this.missed++;
            if (holdAdoptedSnapshot && frame.type === "snapshot" && frame.tabs.some((tab: { sidebar?: unknown }) => tab.sidebar)) {
              this.heldSnapshot = frame;
              return;
            }
          }
          this.onmessage?.({ data: text });
        },
        close: () => queueMicrotask(() => this.close()),
        raw: this.backlog,
      } as unknown as WSContext;

      constructor(url: string) {
        this.url = new URL(url);
        const id = sockets.push(this);
        void Promise.resolve(app.request(this.url.pathname + this.url.search, {
          headers: { "x-test-socket": String(id) },
        })).then(() => {
          this.remote = peers.get(id);
          peers.delete(id);
          if (this.readyState !== 0 || !this.remote) return;
          this.readyState = 1;
          this.onopen?.();
          this.remote.onOpen?.(new Event("open"), this.peer);
        }).catch((error: unknown) => {
          console.error("[hosted-herdr-test] Gateway fixture rejected a socket", error);
          this.onerror?.();
        });
      }

      send(data: string) { this.remote?.onMessage?.(new MessageEvent("message", { data }), this.peer); }
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.remote?.onClose?.(new CloseEvent("close"), this.peer);
        this.onclose?.();
      }
    }

    app.route("/api/terminal", createTerminalWorkspaceRoutes({ runtime, getPrincipal, terminalOwnerIds: terminalRuntimeOwnerIds, hostedHerdr }));
    registerTerminalWebSocketRoutes({
      app, upgradeWebSocket, homePath: root, terminalWorkspaceRuntime: runtime, hostedHerdr,
      terminalLiveOwnership: createTerminalLiveOwnership(), workspaceSessionRuntimeBridge: { consumeSessionAttachment: vi.fn() } as never,
      terminalRuntimeOwnerIds, chatRepository: null, terminalWorkspaceProjectAdmission: createTerminalWorkspaceProjectAdmission({ runtime }),
      getPrincipal, captureTerminalEvent: vi.fn(), logBestEffortFailure: vi.fn(),
      logUnexpectedJsonParseFailure: vi.fn(), logUnexpectedWsSendFailure: vi.fn(),
    });
    registerTerminalEventWebSocket({ app, upgradeWebSocket, hub, getPrincipal, terminalOwnerIds: terminalRuntimeOwnerIds });

    const previousConnection = useConnection.getState();
    const previousSessions = useShellSessions.getState();
    const previousStudio = useStudioShell.getState();
    const previousMode = useNativeDesktopMode.getState();
    const unbind = bindDesktopStudioHost();
    try {
      const headers = { "content-type": "application/json", [CHAT_EXPECTED_TARGET_HEADER]: expectedTarget };
      const candidates = await app.request("/api/terminal/herdr-import?binding=adopt-v1", { headers });
      expect(candidates.status).toBe(200);
      const [{ proof }] = (await candidates.json()).candidates;
      const admitted = await app.request("/api/terminal/herdr-import/adopt", {
        method: "POST", headers, body: JSON.stringify({ ...pane, proof }),
      });
      expect(admitted.status).toBe(201);
      const { ref, incarnation } = await admitted.json();
      const sessionName = `${ref.workspaceId}:${ref.tabId}`;

      const reads: Array<{ url: URL; binding: string | null }> = [];
      const api = createApiClient({ baseUrl: origin, getRuntimeSlot: () => runtimeSlot,
        async fetchFn(url, init) {
          const parsed = new URL(url);
          const binding = new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER);
          reads.push({ url: parsed, binding });
          if (parsed.pathname === "/api/system/info") return Promise.resolve(Response.json({ runtime: { machineId: target.machineId, runtimeSlot } }));
          if (parsed.pathname.startsWith("/api/terminal/")) {
            if (parsed.searchParams.has("scopes") && scenario === "delayed inventory") await pendingInventory.promise;
            if (parsed.searchParams.has("scopes") && failInventory) return Promise.resolve(Response.json({}, { status: 503 }));
            if (parsed.searchParams.has("scopes") && binding !== requestSession) return Promise.resolve(Response.json({}, { status: 401 }));
            return Promise.resolve(app.request(parsed.pathname + parsed.search, init));
          }
          if (parsed.pathname === "/api/v1/studio.spaces.list") return Promise.resolve(Response.json({ ok: true, result: { spaces: [] } }));
          return Promise.resolve(Response.json({ projects: [] }));
        },
      });
      vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
      vi.stubGlobal("WebSocket", MountedSocket);
      vi.mocked(invoke).mockImplementation(async (channel) => (channel === "local-terminal:watch" ? { status: "ready", terminals: [] } : { value: null }) as never);
      useShellSessions.setState({ sessions: [], loading: false, creating: false, error: null });
      useTabs.setState({ tabs: [], activeTabId: null });
      useDesktopStudioGate.setState({ shell: true });
      useStudioShell.setState({ hydrated: true, active: true });
      useNativeDesktopMode.setState({ hydrated: true, mode: "desktop" });
      useConnection.setState({ status: "signed-in", userId: authority.ownerId, handle: "fixture", platformHost: origin,
        authGeneration: generation, runtimeSlot, api });
      registerStudioBuiltins();
      render(<DesktopViewHost overlayOpen={false} />);

      await waitFor(() => expect(reads.find(({ url }) => url.pathname === "/api/terminal/workspaces"
        && url.searchParams.get("scopes") === "herdr")).toMatchObject({ binding: requestSession }));
      if (scenario === "delayed inventory") {
        await waitFor(() => expect(activeEvents().map(({ url }) => url.searchParams.get("scopes"))).toEqual([null]));
        await waitFor(() => expect(useTerminalAgentEvents.getState().tabs[`${workspaceId}:${tabId}`]?.agentStatus).toBe("idle"));
        ordinaryStatus = "blocked";
        await act(() => hub.tick());
        expect(await screen.findByRole("treeitem", { name: "Ordinary shell, Needs you" })).toBeVisible();
        expect(screen.queryByRole("treeitem", { name: /^Review changes/ })).toBeNull();
        pendingInventory.resolve();
      }
      const eventSocket = await waitFor(() => {
        const ready = sockets.find(({ heldSnapshot }) => heldSnapshot);
        expect(ready).toBeDefined();
        return ready!;
      });
      expect(activeEvents()).toEqual([eventSocket]);
      const snapshot = eventSocket.heldSnapshot!;
      expect(snapshot).toMatchObject({ type: "snapshot", tabs: expect.arrayContaining([
        expect.objectContaining({ ref, sidebar: expect.objectContaining({ incarnation, agentSessionTitle: "Review changes" }) }),
      ]) });
      const stale = JSON.parse(JSON.stringify(snapshot));
      const stalePane = stale.tabs.find((tab: { ref: { workspaceId: string } }) => tab.ref.workspaceId === ref.workspaceId);
      stalePane.sidebar.incarnation = `ti_${"0".repeat(32)}`;
      stalePane.sidebar.agentSessionTitle = "Stale Codex topic";
      act(() => eventSocket.onmessage?.({ data: JSON.stringify(stale) }));
      expect(screen.queryByText("Stale Codex topic")).toBeNull();
      expect(screen.queryByRole("treeitem", { name: /^Review changes/ })).toBeNull();
      holdAdoptedSnapshot = false;
      act(() => eventSocket.onmessage?.({ data: JSON.stringify(snapshot) }));
      const row = await screen.findByRole("treeitem", { name: /^Review changes/ });
      expect(within(row).getByRole("img", { name: "Codex" })).toBeVisible();
      expect(row).toHaveClass("ph-no-capture");
      expect(screen.queryByText("Unrelated OSC prompt")).toBeNull();
      expect(sockets.filter(({ url, readyState }) => url.pathname === "/ws/terminal/events" && readyState === 1)).toHaveLength(1);
      expect(eventSocket.url.searchParams.get("sidebar")).toBe("herdr");
      fireEvent.click(within(row).getByRole("button", { name: "Open Review changes in a tab" }));
      expect(await screen.findByText("original pane replay")).toBeVisible();
      const selected = useTabs.getState().tabs.find(({ id }) => id === useTabs.getState().activeTabId);
      expect(selected?.sessionName).toBe(sessionName);
      expect(screen.getByRole("tab", { name: /^Codex Review changes/ })).toBeVisible();
      const terminal = sockets.find(({ url }) => url.pathname === "/ws/terminal/tab");
      expect(terminal?.url.searchParams.get("expectedIncarnation")).toBe(incarnation);
      expect(terminal?.url.searchParams.get("lease")).toBe("exclusive");
      fireEvent.click(screen.getByRole("button", { name: "Send terminal input" }));
      await waitFor(() => expect(input).toEqual(["pwd\n"]));
      expect(calls.filter(({ method }) => method === "terminal.attach" || method === "terminal.run"))
        .toEqual([{ method: "terminal.attach", terminal: pane.address }]);

      fireEvent.click(screen.getByRole("button", { name: "Close Review changes" }));
      await waitFor(() => expect(terminal?.readyState).toBe(3));
      fireEvent.click(within(screen.getByRole("treeitem", { name: /^Review changes/ })).getByRole("button", { name: "Open Review changes in a tab" }));
      expect(await screen.findByText("original pane replay")).toBeVisible();
      expect(useTabs.getState().activeTabId).not.toBeNull();
      expect(sockets.filter(({ url }) => url.pathname === "/ws/terminal/tab").map(({ url }) => url.searchParams.get("expectedIncarnation")))
        .toEqual([incarnation, incarnation]);

      const adoptedTabId = useTabs.getState().activeTabId;
      const losingSocket = sockets.filter(({ url }) => url.pathname === "/ws/terminal/tab").at(-1)!;
      if (scenario === "failed inventory") {
        const inputButton = screen.getByRole("button", { name: "Send terminal input" });
        failInventory = true;
        const before = reads.filter(({ url }) => url.searchParams.get("scopes") === "herdr").length;
        fireEvent.focus(window);
        await waitFor(() => expect(reads.filter(({ url }) => url.searchParams.get("scopes") === "herdr").length).toBeGreaterThan(before));
        await waitFor(() => expect(screen.queryByRole("treeitem", { name: /^Review changes/ })).toBeNull());
        expect(losingSocket.readyState).toBe(3);
        expect(screen.queryByText("original pane replay")).toBeNull();
        fireEvent.click(inputButton);
        expect(input).toEqual(["pwd\n"]);
        expect(screen.getByRole("tab", { name: /^Herdr terminal/ })).toBeVisible();
        await waitFor(() => expect(activeEvents().map(({ url }) => url.searchParams.get("scopes"))).toEqual([null]));
        await waitFor(() => expect(useTerminalAgentEvents.getState().tabs[`${workspaceId}:${tabId}`]?.agentStatus).toBe("idle"));
        ordinaryStatus = "blocked";
        await act(() => hub.tick());
        expect(await screen.findByRole("treeitem", { name: "Ordinary shell, Needs you" })).toBeVisible();

        failInventory = false;
        fireEvent.focus(window);
        await screen.findByRole("treeitem", { name: /^Review changes/ });
        expect(await screen.findByText("original pane replay")).toBeVisible();
        const newStream = sockets.filter(({ url }) => url.pathname === "/ws/terminal/events").at(-1)!;
        expect(newStream).not.toBe(eventSocket);
        expect(eventSocket.readyState).toBe(3);
        expect(activeEvents()).toEqual([newStream]);
      } else if (scenario === "scoped event gap") {
        const beforeInput = screen.getByRole("button", { name: "Send terminal input" });
        const observed = activeEvents()[0]!;
        const ordinaryKey = `${workspaceId}:${tabId}`;
        const countReads = () => reads.filter(({ url }) => url.searchParams.get("scopes") === "herdr").length;
        await waitFor(() => expect(useTerminalAgentEvents.getState().tabs[ordinaryKey]?.agentStatus).toBe("idle"));
        eventReadGate = preGap.promise;
        observed.backlog.bufferedAmount = 2 * 1024 * 1024;
        ordinaryStatus = "working";
        await act(() => hub.tick());
        expect(observed.missed).toBe(1);
        await waitFor(() => expect(screen.queryByRole("treeitem", { name: /^Review changes/ })).toBeNull());
        expect(losingSocket.readyState).toBe(3);
        fireEvent.click(beforeInput);
        expect(input).toEqual(["pwd\n"]);
        observed.backlog.bufferedAmount = 0;

        eventReadGate = postGap.promise;
        await act(async () => { preGap.resolve(); });
        const before = countReads();
        fireEvent.focus(window);
        await waitFor(() => expect(countReads()).toBeGreaterThan(before));
        await waitFor(async () => {
          await act(() => hub.tick());
          expect(gatedReads).toBeGreaterThanOrEqual(2);
        });
        expect(screen.queryByText("original pane replay")).toBeNull();
        ordinaryStatus = "blocked";
        await act(() => hub.tick());
        expect(await screen.findByRole("treeitem", { name: "Ordinary shell, Needs you" })).toBeVisible();
        ordinaryStatus = "done";
        await act(() => hub.tick());
        await waitFor(() => expect(useTerminalAgentEvents.getState().attention?.[ordinaryKey])
          .toEqual({ doneAt: time, seen: false }));
        expect(activeEvents()).toHaveLength(1);
        expect(screen.queryByRole("treeitem", { name: /^Review changes/ })).toBeNull();

        eventReadGate = null;
        await act(async () => { postGap.resolve(); });
        await screen.findByRole("treeitem", { name: /^Review changes/ });
        expect(await screen.findByText("original pane replay")).toBeVisible();
      } else if (scenario === "classic chrome") {
        fireEvent.click(screen.getByRole("radio", { name: "Desktop" }));
        await waitFor(() => expect(screen.queryByTestId("studio-root")).toBeNull());
        expect(screen.getByText("Open Studio to view this terminal.")).toBeVisible();
        expect(document.querySelector('[title*="Review changes"]')).toBeNull();
        expect(screen.queryByRole("button", { name: /Review changes/ })).toBeNull();
        expect(useTabs.getState().tabs.find(({ id }) => id === adoptedTabId)?.title).toBe("Herdr terminal");
        fireEvent.keyDown(window, { ctrlKey: true, metaKey: true, code: "Digit3" });
        await screen.findByRole("treeitem", { name: /^Review changes/ });
        expect(await screen.findByText("original pane replay")).toBeVisible();
      }
      expect(screen.queryByRole("button", { name: /^Split (right|down) pane/ })).toBeNull();

      changeBirth();
      await hub.tick();
      await waitFor(() => expect(screen.queryByRole("treeitem", { name: /^Review changes/ })).toBeNull());
      expect(screen.queryByText("original pane replay")).toBeNull();
      expect(calls.filter(({ method }) => method === "terminal.attach" || method === "terminal.run"))
        .toEqual(Array.from({ length: scenario === "delayed inventory" ? 2 : 3 }, () => ({ method: "terminal.attach", terminal: pane.address })));
      expect(screen.getByRole("tab", { name: /^Herdr terminal/ })).toBeVisible();
      expect(screen.queryByText("Review changes")).toBeNull();
    } finally {
      preGap.resolve();
      postGap.resolve();
      cleanup();
      sockets.forEach((socket) => socket.close());
      hub.shutdown();
      await seen.close();
      await server.close();
      unbind();
      useConnection.setState(previousConnection);
      useShellSessions.setState(previousSessions);
      useTabs.setState({ tabs: [], activeTabId: null });
      useDesktopStudioGate.setState({ shell: null });
      useStudioShell.getState().flush();
      useStudioShell.setState(previousStudio);
      useNativeDesktopMode.setState(previousMode);
      vi.unstubAllGlobals();
    }
  });
}, 20_000);
