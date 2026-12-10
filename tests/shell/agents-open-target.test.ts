// @vitest-environment jsdom
// D63 (requests/ws4-to-ws3-agents-computer-scope.md), Web: an Agents row from another computer must open on
// that computer. Dispatching the current, unscoped open event would open B's ids on A. Instead resolve B's
// authorized gateway path and navigate there with a validated terminal handoff, consumed once on arrival.
// Review (requests/ws3-carry-d63-navigation-review.md): the record must be the requested slot's, a late lookup
// must not override the person's own navigation, and the handoff only opens on the slot it names.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OPEN_TERMINAL_SESSION_EVENT } from "../../shell/src/lib/terminal-session-open";
import { consumeAgentTerminalHandoff, openWebAgentTerminal } from "../../shell/src/lib/agent-terminal-open";

const WS = "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TAB = "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SESSION = `${WS}:${TAB}`;
const target = { kind: "terminal", workspaceId: WS, tabId: TAB } as const;
const preview = { handle: "hamed", runtimeSlot: "preview-1", gatewayPath: "/vm/hamed?runtime=preview-1" };

let events: string[];
const onOpen = (event: Event) => events.push((event as CustomEvent<{ sessionId: string }>).detail.sessionId);
beforeEach(() => { events = []; window.history.replaceState(null, "", "/vm/hamed"); window.addEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen); });
afterEach(() => { window.removeEventListener(OPEN_TERMINAL_SESSION_EVENT, onOpen); });

describe("openWebAgentTerminal", () => {
  it("opens on this computer with the existing event", async () => {
    const navigate = vi.fn();
    const computers = { get: vi.fn() };
    await openWebAgentTerminal(target, "this", { computers, navigate, currentSlot: "primary" });
    await openWebAgentTerminal(target, "primary", { computers, navigate, currentSlot: "primary" });
    expect(events).toEqual([SESSION, SESSION]);
    expect(computers.get).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("navigates to the row's computer with a handoff naming that computer, never opening it here", async () => {
    const navigate = vi.fn();
    const computers = { get: vi.fn(async () => preview) };
    await openWebAgentTerminal(target, "preview-1", { computers, navigate, currentSlot: "primary" });
    expect(computers.get).toHaveBeenCalledWith("preview-1");
    expect(navigate).toHaveBeenCalledWith(`/vm/hamed?runtime=preview-1&openTerminal=${encodeURIComponent(SESSION)}&openTerminalSlot=preview-1`);
    expect(events).toEqual([]);
  });

  it("refuses a record for another computer, a non-canonical path, a failed lookup or a malformed slot", async () => {
    const navigate = vi.fn();
    const onError = vi.fn();
    const deps = (get: () => Promise<{ gatewayPath: string; runtimeSlot?: string; handle?: string }>) => ({ computers: { get }, navigate, currentSlot: "primary", onError });
    await openWebAgentTerminal(target, "build-server", deps(async () => ({ gatewayPath: "/vm/hamed", runtimeSlot: "primary", handle: "hamed" })));
    await openWebAgentTerminal(target, "build-server", deps(async () => ({ gatewayPath: "/vm/hamed?runtime=build-server" })));
    await openWebAgentTerminal(target, "preview-1", deps(async () => ({ ...preview, gatewayPath: "https://evil.test/" })));
    await openWebAgentTerminal(target, "preview-1", deps(async () => ({ ...preview, gatewayPath: "/vm/other?runtime=preview-1" })));
    await openWebAgentTerminal(target, "preview-1", deps(async () => { throw new Error("403"); }));
    await openWebAgentTerminal(target, "../x", deps(vi.fn()));
    expect(navigate).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(onError).toHaveBeenCalledTimes(6);
  });

  it("drops a lookup that settles after the person navigated elsewhere", async () => {
    let resolve!: (value: typeof preview) => void;
    const navigate = vi.fn();
    const onError = vi.fn();
    const pending = openWebAgentTerminal(target, "preview-1", { currentSlot: "primary", navigate, onError, computers: { get: () => new Promise((done) => { resolve = done; }) } });
    window.history.replaceState(null, "", "/vm/hamed?runtime=other-server");
    resolve(preview);
    await pending;
    expect(navigate).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("consumeAgentTerminalHandoff", () => {
  it("opens a valid handoff once, on the computer it names, and removes it from the URL", () => {
    window.history.replaceState(null, "", `/vm/hamed?runtime=preview-1&openTerminal=${encodeURIComponent(SESSION)}&openTerminalSlot=preview-1`);
    consumeAgentTerminalHandoff();
    consumeAgentTerminalHandoff();
    expect(events).toEqual([SESSION]);
    expect(window.location.search).toBe("?runtime=preview-1");
  });

  it("ignores and strips a handoff for another computer, without a slot, or malformed", () => {
    for (const url of [
      `/vm/hamed?openTerminal=${encodeURIComponent(SESSION)}&openTerminalSlot=preview-1`,
      `/vm/hamed?runtime=preview-1&openTerminal=${encodeURIComponent(SESSION)}`,
      "/vm/hamed?openTerminal=%3Cscript%3E&openTerminalSlot=primary",
    ]) {
      window.history.replaceState(null, "", url);
      consumeAgentTerminalHandoff();
      expect(window.location.search).not.toContain("openTerminal");
    }
    expect(events).toEqual([]);
  });
});
