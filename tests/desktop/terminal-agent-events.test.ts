import { afterEach, describe, expect, it } from "vitest";
import type { TerminalEventsSocket } from "@matrix-os/ui/terminal-agents";
import {
  buildTerminalEventsWsUrl,
  desktopTerminalFolderFor,
  useTerminalAgentEvents,
  wireTerminalAgentEvents,
} from "@desktop/renderer/src/stores/terminal-agent-events";

const workspaceId = `tws_${"0".repeat(32)}`;
const tabId = `tt_${"a".repeat(32)}`;

class FakeSocket implements TerminalEventsSocket {
  readyState = 0;
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(): void {}
  close(): void { this.closed = true; this.readyState = 3; this.onclose?.({}); }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
let dispose: (() => void) | null = null;
afterEach(() => { dispose?.(); dispose = null; });

describe("desktop terminal events connection", () => {
  // Fault detected: Electron connects to the wrong computer's events stream, or drops the
  // runtime slot so a secondary computer's agents never report.
  it("builds the events URL for the selected computer like the kernel socket", () => {
    expect(buildTerminalEventsWsUrl("https://app.matrix-os.com/", "primary")).toBe("wss://app.matrix-os.com/ws/terminal/events?cwd=live&control=requests&sidebar=herdr&scopes=herdr&rowAction=live&launch=repo-v1");
    expect(buildTerminalEventsWsUrl("http://localhost:4000", "vm 2")).toBe("ws://localhost:4000/ws/terminal/events?cwd=live&control=requests&sidebar=herdr&scopes=herdr&rowAction=live&launch=repo-v1&runtime=vm%202");
  });

  // Fault detected: remote tab status never reaches the Electron store, or a computer
  // switch keeps the old computer's tabs and socket alive.
  it("publishes snapshots and replaces the connection when the computer changes", async () => {
    const sockets: FakeSocket[] = [];
    const createSocket = (url: string) => { const socket = new FakeSocket(url); sockets.push(socket); return socket; };
    dispose = wireTerminalAgentEvents({ baseUrl: "https://app.matrix-os.com", runtimeSlot: "primary", createSocket });
    await flush();
    expect(sockets.map((socket) => socket.url)).toEqual(["wss://app.matrix-os.com/ws/terminal/events?cwd=live&control=requests&sidebar=herdr&scopes=herdr&rowAction=live&launch=repo-v1"]);
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "snapshot", seq: 1, tabs: [
      { ref: { workspaceId, tabId }, name: "review", cwd: "", state: "live", agentStatus: "blocked" },
    ] }) });
    expect(useTerminalAgentEvents.getState().connected).toBe(true);
    expect(useTerminalAgentEvents.getState().tabs[`${workspaceId}:${tabId}`]?.agentStatus).toBe("blocked");
    expect(useTerminalAgentEvents.getState().runtimeSlot).toBe("primary");

    dispose = wireTerminalAgentEvents({ baseUrl: "https://app.matrix-os.com", runtimeSlot: "second", createSocket });
    expect(sockets[0]!.closed).toBe(true);
    expect(useTerminalAgentEvents.getState()).toMatchObject({ connected: false, runtimeSlot: null, tabs: {} });
    await flush();
    expect(sockets[1]!.url).toBe("wss://app.matrix-os.com/ws/terminal/events?cwd=live&control=requests&sidebar=herdr&scopes=herdr&rowAction=live&launch=repo-v1&runtime=second");

    dispose();
    dispose = null;
    expect(sockets[1]!.closed).toBe(true);
    // A frame from a stopped connection must not restore old tabs.
    sockets[1]!.onmessage?.({ data: JSON.stringify({ type: "snapshot", seq: 2, tabs: [] }) });
    expect(useTerminalAgentEvents.getState().connected).toBe(false);
  });

  it("uses only the exact live pane and incarnation on the selected runtime for a folder action", async () => {
    const socket = new FakeSocket("fixture");
    const ref = { workspaceId, tabId };
    const incarnation = `ti_${"a".repeat(32)}`;
    dispose = wireTerminalAgentEvents({ baseUrl: "https://app.matrix-os.com", runtimeSlot: "second", createSocket: () => socket });
    await flush();
    socket.onmessage?.({ data: JSON.stringify({ type: "snapshot", seq: 1, tabs: [{
      ref, name: "review", cwd: "old-folder", state: "live",
      currentFolder: { cwd: "current-folder", incarnation, updatedAt: "2026-12-10T12:00:00.000Z" },
    }] }) });
    const request = { id: "20000000-0000-4000-8000-000000000001", incarnation: `terminal-${"1".repeat(32)}`, actorId: "user_editor" };
    const key = `${workspaceId}:${tabId}`;
    socket.onmessage?.({ data: JSON.stringify({ type: "team", seq: 2, tabs: { [key]: {
      ref, inputMode: "owner", scopeId: "10000000-0000-4000-8000-000000000001",
      participants: [{ actorId: "user_editor", displayName: "Editor", role: "editor", connections: 1 }],
      marks: [], controlRequest: request,
    } } }) });
    const state = useTerminalAgentEvents.getState();
    expect(state.team?.[key]?.controlRequest).toEqual(request);
    expect(desktopTerminalFolderFor(state, "second", { ...ref, incarnation })).toBe("current-folder");
    expect(desktopTerminalFolderFor(state, "primary", { ...ref, incarnation })).toBeNull();
    expect(desktopTerminalFolderFor(state, "second", { ...ref, incarnation: `ti_${"b".repeat(32)}` })).toBeNull();
    expect(desktopTerminalFolderFor(state, "second", { ...ref, tabId: `tt_${"b".repeat(32)}`, incarnation })).toBeNull();
    dispose();
    expect(desktopTerminalFolderFor(useTerminalAgentEvents.getState(), "second", { ...ref, incarnation })).toBeNull();
    expect(useTerminalAgentEvents.getState().team?.[key]).toBeUndefined();
  });
});
