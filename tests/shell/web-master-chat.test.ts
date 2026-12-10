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
