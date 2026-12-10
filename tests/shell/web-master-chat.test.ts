// @vitest-environment jsdom
// Outcome (5.1 `3060:17209`, t1jb call): on Web, a fresh start with no Chat open shows the master chat as the first
// tab without changing the active tab; a start with a Chat already open changes nothing.
// Faults detected: no first-reach path to the master chat once Pinned is dropped, the master chat stealing focus
// from the restored tab, an open Chat window switched away from the owner's current conversation.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { openWebMasterChatFirst } from "../../shell/src/components/studio/web-master-chat";

const win = (id: string, path: string, zIndex: number) => ({ id, title: path, path, x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex });

beforeEach(() => { useWindowManager.setState({ windows: [win("t1", "__terminal__", 1)], focusedWindowId: "t1" }); });

describe("openWebMasterChatFirst", () => {
  it("with no Chat open, opens Chat first in the strip on the master conversation, keeping the active tab", () => {
    const switchConversation = vi.fn();
    expect(openWebMasterChatFirst("chat_global", switchConversation)).toBe(true);
    const { windows, focusedWindowId } = useWindowManager.getState();
    expect(windows[0]?.path).toBe("__chat__");
    expect(focusedWindowId).toBe("t1");
    expect(switchConversation).toHaveBeenCalledWith("chat_global");
  });

  it("with a Chat already open, changes nothing", () => {
    useWindowManager.setState({ windows: [win("t1", "__terminal__", 1), win("c1", "__chat__", 2)], focusedWindowId: "t1" });
    const switchConversation = vi.fn();
    expect(openWebMasterChatFirst("chat_global", switchConversation)).toBe(false);
    expect(useWindowManager.getState().windows.map((w) => w.id)).toEqual(["t1", "c1"]);
    expect(switchConversation).not.toHaveBeenCalled();
  });
});

// Fault (t1jb + WS-3 receipt ws3-which-receipt-78d7d1c4ae-click): on a fresh QA start the inserted Chat tab read "Chat"
// and held the latest ordinary conversation, because the master switch ran before the Chat list loaded under the
// settled owner scope, and the scope change reset the selection to the latest Chat. The switch waits for that list.
describe("useWebMasterChatFirst", () => {
  it("waits for startup and a fresh Chat list, then opens the master chat once", async () => {
    vi.resetModules();
    const { renderHook } = await import("@testing-library/react");
    const { useWindowManager: windows } = await import("../../shell/src/hooks/useWindowManager");
    const { useWebMasterChatFirst } = await import("../../shell/src/components/studio/web-master-chat");
    windows.setState({ windows: [win("t1", "__terminal__", 1)], focusedWindowId: "t1" });
    const switchConversation = vi.fn();
    const { rerender } = renderHook((props: { settled: boolean; fresh?: boolean; master: string | null }) =>
      useWebMasterChatFirst({ startupSettled: props.settled, masterChatId: props.master, chat: { switchConversation, navigationFresh: props.fresh } }),
    { initialProps: { settled: false, fresh: false, master: "chat_global" } });
    rerender({ settled: true, fresh: false, master: "chat_global" });
    rerender({ settled: true, fresh: undefined, master: "chat_global" });
    rerender({ settled: true, fresh: true, master: null });
    expect(switchConversation).not.toHaveBeenCalled();
    expect(windows.getState().windows.some((entry) => entry.path === "__chat__")).toBe(false);
    rerender({ settled: true, fresh: true, master: "chat_global" });
    expect(switchConversation).toHaveBeenCalledTimes(1);
    expect(switchConversation).toHaveBeenCalledWith("chat_global");
    expect(windows.getState().windows[0]?.path).toBe("__chat__");
    expect(windows.getState().focusedWindowId).toBe("t1");
    // Once per start: a later list refresh or a closed and reopened Chat never forces the master chat back.
    rerender({ settled: true, fresh: false, master: "chat_global" });
    rerender({ settled: true, fresh: true, master: "chat_global" });
    expect(switchConversation).toHaveBeenCalledTimes(1);
  });
});
