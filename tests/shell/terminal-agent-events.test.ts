// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { withEventFolders } from "../../packages/ui/src/studio/model/sidebar-live-folder.js";
import { useTerminalAgentEvents } from "../../shell/src/stores/terminal-agent-events.js";

const route = vi.hoisted(() => ({ gateway: "https://gateway.test/vm/main" }));
vi.mock("../../shell/src/lib/gateway.js", () => ({
  getGatewayUrl: () => route.gateway,
  getGatewayWs: () => `${route.gateway.replace(/^https:/, "wss:")}/ws`,
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("updates the sidebar from the selected gateway's live folder stream between list polls", async () => {
  const sockets: TerminalSocket[] = [];
  class TerminalSocket {
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;

    constructor(readonly url: string) {
      sockets.push(this);
    }

    close() {
      this.onmessage = null;
    }
  }

  vi.stubGlobal("WebSocket", TerminalSocket);
  vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
  vi.stubEnv("NEXT_PUBLIC_E2E_AUTHENTICATE_WS", "1");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    token: "fixture-token",
    expiresAt: Date.now() + 60_000,
  })));

  const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
  const name = `${ref.workspaceId}:${ref.tabId}`;
  const cwd = "projects/launch";
  const incarnation = `ti_${"3".repeat(32)}`;
  const currentFolder = { cwd: "projects/current", incarnation, updatedAt: "2026-12-10T12:00:00.000Z" };
  const sessions = [{ name, cwd, incarnation, currentFolder: null as typeof currentFolder | null }];
  const release = useTerminalAgentEvents.getState().retain();

  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    expect(socket.url).toBe("wss://gateway.test/vm/main/ws/terminal/events?cwd=live&control=requests&sidebar=herdr&scopes=herdr&rowAction=live&launch=repo-v1&token=fixture-token");
    socket.onmessage?.({ data: JSON.stringify({ type: "snapshot", seq: 1, tabs: [{ ref, name: "shell", cwd, state: "live" }] }) });
    socket.onmessage?.({ data: JSON.stringify({ type: "event", seq: 2, event: { kind: "cwd", ref, currentFolder } }) });
    expect(withEventFolders(sessions, useTerminalAgentEvents.getState().tabs)).toEqual([
      { name, cwd, incarnation, currentFolder },
    ]);
    const request = { id: "20000000-0000-4000-8000-000000000001", incarnation: `terminal-${"1".repeat(32)}`, actorId: "user_editor" };
    socket.onmessage?.({ data: JSON.stringify({ type: "team", seq: 3, tabs: { [name]: {
      ref, inputMode: "owner", scopeId: "10000000-0000-4000-8000-000000000001",
      participants: [{ actorId: "user_editor", displayName: "Editor", role: "editor", connections: 1 }],
      marks: [], controlRequest: request,
    } } }) });
    expect(useTerminalAgentEvents.getState().team?.[name]?.controlRequest).toEqual(request);
    socket.onclose?.({});
    expect(useTerminalAgentEvents.getState().team?.[name]).toBeUndefined();
  } finally {
    release();
  }
});


it("attests the connected socket's route and clears it on a new document selection generation or disconnect", async () => {
  const sockets: TerminalSocket[] = [];
  class TerminalSocket {
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    constructor(readonly url: string) { sockets.push(this); }
    close() {}
  }
  vi.stubGlobal("WebSocket", TerminalSocket);
  vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
  vi.stubEnv("NEXT_PUBLIC_E2E_AUTHENTICATE_WS", "1");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ token: "fixture-token", expiresAt: Date.now() + 60_000 })));
  const main = route.gateway;
  const laptop = "https://gateway.test/vm/main/~runtime/owned-laptop";
  const releaseMain = useTerminalAgentEvents.getState().retain();
  let releaseLaptop: (() => void) | undefined;
  const snapshot = { data: JSON.stringify({ type: "snapshot", seq: 1, tabs: [] }) };
  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const stale = sockets[0]!.onmessage!;
    stale(snapshot);
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBe(main);
    stale({ data: JSON.stringify({ type: "missed", seq: 2 }) });
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBeNull();
    stale({ data: JSON.stringify({ type: "snapshot", seq: 3, tabs: [] }) });
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBe(main);
    route.gateway = laptop;
    releaseLaptop = useTerminalAgentEvents.getState().retain();
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBeNull();
    stale(snapshot);
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBeNull();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.onmessage!(snapshot);
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBe(laptop);
    sockets[1]!.onclose!({});
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBeNull();
  } finally {
    releaseLaptop?.();
    releaseMain();
    route.gateway = main;
  }
});

it("clears the connected gateway when a new binding generation selects the same route", async () => {
  const sockets: TerminalSocket[] = [];
  class TerminalSocket {
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    constructor(readonly url: string) { sockets.push(this); }
    close() {}
  }
  vi.stubGlobal("WebSocket", TerminalSocket);
  vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
  vi.stubEnv("NEXT_PUBLIC_E2E_AUTHENTICATE_WS", "1");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ token: "fixture-token", expiresAt: Date.now() + 60_000 })));
  const original = useTerminalAgentEvents.getState().retain({ generation: 1, signal: new AbortController().signal });
  let replacement: (() => void) | undefined;
  const snapshot = { data: JSON.stringify({ type: "snapshot", seq: 1, tabs: [] }) };
  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const stale = sockets[0]!.onmessage!;
    stale(snapshot);
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBe(route.gateway);
    replacement = useTerminalAgentEvents.getState().retain({ generation: 2, signal: new AbortController().signal });
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBeNull();
    stale(snapshot);
    expect(useTerminalAgentEvents.getState().connectedGatewayUrl).toBeNull();
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    sockets[1]!.onmessage!(snapshot);
    expect(useTerminalAgentEvents.getState()).toMatchObject({ connectedGatewayUrl: route.gateway, connectedBindingGeneration: 2 });
  } finally {
    replacement?.();
    original();
  }
});

it("opens and attests the binding's explicit runtime route instead of its cookie-routed document", async () => {
  const sockets: TerminalSocket[] = [];
  class TerminalSocket {
    onmessage: ((event: { data: string }) => void) | null = null;
    constructor(readonly url: string) { sockets.push(this); }
    close() {}
  }
  vi.stubGlobal("WebSocket", TerminalSocket);
  vi.stubEnv("NEXT_PUBLIC_E2E_TEST_BYPASS", "1");
  vi.stubEnv("NEXT_PUBLIC_E2E_AUTHENTICATE_WS", "1");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ token: "fixture-token", expiresAt: Date.now() + 60_000 })));
  const gatewayUrl = "https://gateway.test/vm/main/~runtime/owned-laptop";
  const binding = new AbortController();
  const release = useTerminalAgentEvents.getState().retain({ generation: 3, gatewayUrl, signal: binding.signal });
  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(new URL(sockets[0]!.url).pathname).toBe("/vm/main/~runtime/owned-laptop/ws/terminal/events");
    sockets[0]!.onmessage!({ data: JSON.stringify({ type: "snapshot", seq: 1, tabs: [] }) });
    expect(useTerminalAgentEvents.getState()).toMatchObject({ connectedGatewayUrl: gatewayUrl, connectedBindingGeneration: 3 });
    binding.abort();
    expect(useTerminalAgentEvents.getState()).toMatchObject({ connected: false, connectedGatewayUrl: null, connectedBindingGeneration: null });
  } finally { release(); }
});
