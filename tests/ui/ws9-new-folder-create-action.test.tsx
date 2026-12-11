// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerFilesNewFolderAction } from "../../packages/ui/src/files/studio-new-folder";
import { useFilesRequest } from "../../packages/ui/src/files/files-request-slot";
import { useNewMenuSections } from "../../packages/ui/src/studio/shell/NewMenu";
import { setActiveContext } from "../../packages/ui/src/studio/registry/top-bar-slots";
import { studioHost } from "../../packages/ui/src/studio/registry/studio-host";
import { studioCommands } from "../../packages/ui/src/studio/registry/registries";
import { studioCommandForEvent } from "../../packages/ui/src/studio/model/shortcuts";

/**
 * Figma L7.1 New… (3184:125248): "New folder" closes the menu's last group. It creates the folder in the active
 * tab's project folder on its computer, or that computer's home (t1jb), by opening Files with that request.
 */
let undo: () => void = () => undefined;
afterEach(() => { undo(); cleanup(); });

const menu = () => renderHook(() => useNewMenuSections({ isFlagOn: (flag) => flag === "studio_v2_ws9", newChat: { run: vi.fn() } })).result.current;
const lastSection = () => menu().at(-1)!;
const firstSeen = () => {
  const seen: unknown[] = [];
  renderHook(() => { const request = useFilesRequest(); seen.push(request); return request; });
  return seen[0];
};

describe("New… › New folder (L7.1)", () => {
  it("sits in the menu's last group behind studio_v2_ws9", () => {
    undo = registerFilesNewFolderAction();
    expect(lastSection().items.map((item) => item.label)).toContain("New folder");
    expect(renderHook(() => useNewMenuSections({ isFlagOn: () => false })).result.current.flatMap((section) => section.items.map((item) => item.label))).not.toContain("New folder");
  });

  it("opens Files on the active computer asking for a folder in the active project", () => {
    const openFiles = vi.fn();
    undo = registerFilesNewFolderAction({ openFiles });
    act(() => setActiveContext({ computerId: "computer:primary", projectId: "site", tabId: "t1", project: { id: "p1", slug: "site" } }));
    const newFolder = lastSection().items.find((item) => item.label === "New folder")!;
    act(() => newFolder.onSelect!());
    expect(openFiles).toHaveBeenCalledWith("computer:primary");
    expect(firstSeen()).toEqual({ location: { computerId: "computer:primary", path: "" }, project: { id: "p1", slug: "site" }, action: "new-folder" });
  });

  it("asks for the computer's home when no project is active", () => {
    undo = registerFilesNewFolderAction({ openFiles: vi.fn() });
    act(() => setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "t2", project: null }));
    const newFolder = lastSection().items.find((item) => item.label === "New folder")!;
    act(() => newFolder.onSelect!());
    expect(firstSeen()).toMatchObject({ project: null, action: "new-folder" });
  });

  // WS-3 (db252f7410): L7.1 shows New folder's key per platform, and a Studio command with that key runs it.
  it("shows Ctrl+Alt+N / ⌘⌥N in the menu, and the key runs New folder", () => {
    const openFiles = vi.fn();
    undo = registerFilesNewFolderAction({ openFiles });
    expect(lastSection().items.find((item) => item.label === "New folder")!.shortcut).toBe("Ctrl+Alt+N");
    const command = studioCommandForEvent({ key: "n", code: "KeyN", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }, studioCommands.list(), (flag) => flag === "studio_v2_ws9", false);
    expect(command?.id).toBe("files.new-folder");
    act(() => setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "t4", project: null }));
    act(() => command!.run());
    expect(openFiles).toHaveBeenCalledWith("computer:primary");
    expect(studioCommandForEvent({ key: "n", code: "KeyN", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }, studioCommands.list(), () => false, false)).toBeNull();
  });

  it("says so when no computer is active, and opens nothing", () => {
    const openFiles = vi.fn();
    const notify = vi.fn();
    undo = registerFilesNewFolderAction({ openFiles, notify });
    act(() => setActiveContext({ computerId: null, projectId: null, tabId: null, project: null }));
    const newFolder = lastSection().items.find((item) => item.label === "New folder")!;
    act(() => newFolder.onSelect!());
    expect(notify).toHaveBeenCalledWith("Open a computer to add a folder.");
    expect(openFiles).not.toHaveBeenCalled();
  });

  it("runs the mounted Studio editor from the existing key without opening Files", () => {
    firstSeen();
    const openInlineFolder = vi.fn(() => true);
    const openFiles = vi.fn();
    const release = studioHost.bind({ openTab: vi.fn(), openSettings: vi.fn(), openInlineFolder });
    try {
      undo = registerFilesNewFolderAction({ openFiles });
      act(() => setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "active-space", project: null }));
      const command = studioCommandForEvent({ key: "n", code: "KeyN", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }, studioCommands.list(), (flag) => flag === "studio_v2_ws9", false);
      expect(command?.id).toBe("files.new-folder");
      act(() => command!.run());
      expect(openInlineFolder).toHaveBeenCalledOnce();
      expect(openFiles).not.toHaveBeenCalled();
      expect(firstSeen()).toBeNull();
    } finally {
      release();
    }
  });

  it("opens the Files builtin through the Studio host by default (Web)", () => {
    const openTab = vi.fn();
    const release = studioHost.bind({ openTab } as never);
    try {
      undo = registerFilesNewFolderAction();
      act(() => setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "t3", project: null }));
      const newFolder = lastSection().items.find((item) => item.label === "New folder")!;
      act(() => newFolder.onSelect!());
      expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__file-browser__" }, { title: "Files" });
    } finally {
      release?.();
    }
  });
});
