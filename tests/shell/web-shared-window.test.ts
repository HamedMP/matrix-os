// @vitest-environment jsdom
// Spec 2789 §19 (ENG-767): on Web a shared-item tab is a window whose path encodes the contract's shared ref, so the
// window layout persists it and a reload restores it (the surface then re-authorizes, like any mount).
// Faults detected: a shared window not restorable after reload (filtered out of the saved built-ins) or a tampered
// saved path restoring; the window's ref, tab kind or right-panel scope not derived from its path (the panel falling
// back to this computer's Files); a same-scope reopen opening a second window; a newer generation not updating the
// window in place, or an older one rolling it back; a bound terminal incarnation not persisted into the path.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioSharedTabRef } from "@matrix-os/contracts/studio";
import { parseStudioSharedPath, studioSharedPath } from "@matrix-os/ui/studio";
import { useWindowManager } from "../../shell/src/hooks/useWindowManager";
import { isRestorableBuiltInAppPath } from "../../shell/src/lib/builtin-apps";
import { webWindowRef, windowTabKind } from "../../shell/src/components/studio/web-studio-model";
import { webPanelScope } from "../../shell/src/components/studio/web-panel-scope";
import { bindWebSharedTerminal, openWebSharedWindow } from "../../shell/src/components/studio/web-shared-window";

const REF: StudioSharedTabRef = {
  kind: "shared", resourceKind: "terminal", scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f",
  ownerId: "user_Owner", authorityGeneration: 4,
};
const PATH = studioSharedPath(REF)!;

const open = vi.fn((name: string, path: string) => useWindowManager.getState().openWindow(name, path, 0));

beforeEach(() => {
  open.mockClear();
  useWindowManager.setState({ windows: [], focusedWindowId: null });
});

describe("Web shared windows", () => {
  it("restore after a reload only for a valid shared path", () => {
    expect(isRestorableBuiltInAppPath(PATH)).toBe(true);
    expect(isRestorableBuiltInAppPath("__shared__")).toBe(false);
    expect(isRestorableBuiltInAppPath(`${PATH}&org=org_x`)).toBe(false);
    expect(isRestorableBuiltInAppPath(PATH.replace("kind=terminal", "kind=app"))).toBe(false);
  });

  it("derive their ref, tab kind and right-panel scope from the path", () => {
    expect(webWindowRef(PATH, "computer:primary")).toEqual(REF);
    expect(windowTabKind(PATH)).toBe("shared");
    // Another owner's runtime: a synthetic computer that matches none of this owner's, as on Electron.
    expect(webPanelScope({ computerId: "computer:primary", activeWindow: { path: PATH }, openedTerminal: null, sessions: [] }))
      .toEqual({ computerId: `shared:${REF.scopeId}`, projectId: null, activeTab: REF });
  });

  it("open one window per scope; a newer generation updates it in place, an older one never rolls it back", () => {
    openWebSharedWindow(REF, "Shared item", open);
    openWebSharedWindow({ ...REF }, "Shared item", open);
    expect(useWindowManager.getState().windows).toHaveLength(1);
    const { id } = useWindowManager.getState().windows[0]!;
    useWindowManager.setState({ windows: useWindowManager.getState().windows.map((win) => ({ ...win, path: studioSharedPath({ ...REF, terminalIncarnation: "inc_7f3a" })! })) });
    openWebSharedWindow({ ...REF, authorityGeneration: 6, runtimeId: "owned-new" }, "Shared item", open);
    const windows = useWindowManager.getState().windows;
    expect(windows).toHaveLength(1);
    expect(windows[0]!.id).toBe(id);
    expect(parseStudioSharedPath(windows[0]!.path)).toEqual({ ...REF, authorityGeneration: 6, runtimeId: "owned-new", terminalIncarnation: "inc_7f3a" });
    openWebSharedWindow(REF, "Shared item", open);
    expect(parseStudioSharedPath(useWindowManager.getState().windows[0]!.path)?.authorityGeneration).toBe(6);
    expect(useWindowManager.getState().focusedWindowId).toBe(id);
  });

  it("refuse an invalid ref", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      openWebSharedWindow({ ...REF, scopeId: "nope" }, "Shared item", open);
    } finally { warn.mockRestore(); }
    expect(open).not.toHaveBeenCalled();
  });

  it("ENG-570: a bound terminal incarnation is written into that window's path only", () => {
    openWebSharedWindow(REF, "Shared item", open);
    useWindowManager.getState().openWindow("Brain", "__brain__", 0);
    const [shared, brain] = useWindowManager.getState().windows;
    bindWebSharedTerminal(shared!.id, "inc_9b2c");
    bindWebSharedTerminal(brain!.id, "inc_9b2c");
    bindWebSharedTerminal(shared!.id, "bad id!");
    const windows = useWindowManager.getState().windows;
    expect(parseStudioSharedPath(windows[0]!.path)).toEqual({ ...REF, terminalIncarnation: "inc_9b2c" });
    expect(windows[1]!.path).toBe("__brain__");
  });
});
