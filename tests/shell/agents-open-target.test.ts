// @vitest-environment jsdom
// D63 (requests/ws4-to-ws3-agents-computer-scope.md), Web: an Agents row from another computer must open on
// that computer. Dispatching the current, unscoped open event would open B's ids on A. Instead resolve B's
// authorized gateway path and navigate there with a validated terminal handoff, consumed once on arrival.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_TERMINAL_SESSION_EVENT } from "../../shell/src/lib/terminal-session-open";
import { consumeAgentTerminalHandoff, openWebAgentTerminal } from "../../shell/src/lib/agent-terminal-open";

const WS = "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TAB = "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SESSION = `${WS}:${TAB}`;
const target = { kind: "terminal", workspaceId: WS, tabId: TAB } as const;

describe("openWebAgentTerminal", () => {
  let events: string[];
  const onOpen = (event: Event) => events.push((event as CustomEvent<{ sessionId: string }>).detail.sessionId);
  beforeEach(() => { events = []; window.addEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen); });
  afterEach(() => { window.removeEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen); });

  it("opens on this computer with the existing event", async () => {
    const navigate = vi.fn();
    const computers = { get: vi.fn() };
    await openWebAgentTerminal(target, "this", { computers, navigate, currentSlot: "primary" });
    await openWebAgentTerminal(target, "primary", { computers, navigate, currentSlot: "primary" });
    expect(events).toEqual([SESSION, SESSION]);
    expect(computers.get).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("navigates to the row's computer with the handoff, never opening it here", async () => {
    const navigate = vi.fn();
    const computers = { get: vi.fn(async () => ({ gatewayPath: "/vm/hamed?runtime=preview-1" })) };
    await openWebAgentTerminal(target, "preview-1", { computers, navigate, currentSlot: "primary" });
    expect(computers.get).toHaveBeenCalledWith("preview-1");
    expect(navigate).toHaveBeenCalledWith(`/vm/hamed?runtime=preview-1&openTerminal=${encodeURIComponent(SESSION)}`);
    expect(events).toEqual([]);
  });

  it("does nothing here for an unexpected gateway path, a failed lookup or a malformed slot", async () => {
    const navigate = vi.fn();
    const onError = vi.fn();
    await openWebAgentTerminal(target, "preview-1", { computers: { get: vi.fn(async () => ({ gatewayPath: "https://evil.test/" })) }, navigate, currentSlot: "primary", onError });
    await openWebAgentTerminal(target, "preview-1", { computers: { get: vi.fn(async () => { throw new Error("403"); }) }, navigate, currentSlot: "primary", onError });
    await openWebAgentTerminal(target, "../x", { computers: { get: vi.fn() }, navigate, currentSlot: "primary", onError });
    expect(navigate).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(3);
  });
});

describe("consumeAgentTerminalHandoff", () => {
  it("opens a valid handoff once and removes it from the URL", () => {
    window.history.replaceState(null, "", `/vm/hamed?runtime=preview-1&openTerminal=${encodeURIComponent(SESSION)}`);
    const events: string[] = [];
    const onOpen = (event: Event) => events.push((event as CustomEvent<{ sessionId: string }>).detail.sessionId);
    window.addEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen);
    consumeAgentTerminalHandoff();
    consumeAgentTerminalHandoff();
    window.removeEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen);
    expect(events).toEqual([SESSION]);
    expect(window.location.search).toBe("?runtime=preview-1");
  });

  it("ignores and strips a malformed handoff", () => {
    window.history.replaceState(null, "", "/vm/hamed?openTerminal=%3Cscript%3E");
    const onOpen = vi.fn();
    window.addEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen);
    consumeAgentTerminalHandoff();
    window.removeEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen);
    expect(onOpen).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });
});
