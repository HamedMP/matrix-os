// @vitest-environment jsdom
// Outcome: a Studio tab for a built-in opens the real surface, never an AppViewer `/files/__…` request.
// Faults detected: `__terminal__`/`__file-browser__`/registered `__name__` paths falling through to AppViewer.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/AppViewer", () => ({ AppViewer: ({ path, onOpenApp }: { path: string; onOpenApp?: (name: string, path: string) => void }) => <div>{`appviewer:${path}`}<button type="button" onClick={() => onOpenApp?.("Desktop", "__os-view-desktop__")}>open desktop</button></div> }));
vi.mock("@/components/terminal/TerminalApp", () => ({ TerminalApp: () => <div>terminal</div> }));
vi.mock("@/components/file-browser/FileBrowser", () => ({ FileBrowser: () => <div>files</div> }));
vi.mock("@/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => <div>preview</div> }));
vi.mock("@/components/system-activity/ActivityMonitorApp", () => ({ ActivityMonitorApp: () => <div>activity</div> }));
vi.mock("@/components/studio/WebChatSurface", () => ({ WebChatSurface: () => <div>chat</div> }));

import { registerTabSurface, tabSurfaces, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { WebTabSurface } from "../../shell/src/components/studio/WebTabSurfaces";

afterEach(() => { cleanup(); tabSurfaces.clear(); });

const win = (path: string) => ({ id: "w", title: "t", path, x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 });

describe("Web Studio tab surfaces", () => {
  it.each([["__terminal__", "terminal"], ["__terminal__:main", "terminal"], ["__file-browser__", "files"], ["__preview-window__", "preview"]])("%s renders %s", (path, text) => {
    render(<WebTabSurface win={win(path)} active />);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/^appviewer:/)).toBeNull();
  });

  it("a registered __name__ surface renders through the registry; an unknown one shows a designed state", () => {
    registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", component: () => <div>brain page</div> });
    render(<WebTabSurface win={win("__brain__")} active />);
    expect(screen.getByText("brain page")).toBeInTheDocument();
    cleanup();
    render(<WebTabSurface win={win("__nobody__")} active />);
    expect(screen.getByText("This page isn't available")).toBeInTheDocument();
    expect(screen.queryByText(/^appviewer:/)).toBeNull();
  });

  it("renders the requested built-in computer and retains the legacy unscoped fallback", () => {
    function ScheduleComputer({ tabRef }: TabSurfaceProps) {
      return <div>{tabRef.computerId}</div>;
    }
    registerTabSurface({ id: "schedules", kind: "builtin", path: "__schedules__", component: ScheduleComputer });
    const window = win("__schedules__");
    const studioBuiltinRef = { kind: "builtin", computerId: "computer:laptop", path: window.path } as const;
    const scopedWindow = { ...window, studioBuiltinRef };
    const { rerender } = render(<WebTabSurface win={scopedWindow} active />);
    expect(screen.getByText("computer:laptop")).toBeInTheDocument();

    rerender(<WebTabSurface win={window} active />);
    expect(screen.getByText("local")).toBeInTheDocument();
    expect(screen.queryByText("computer:laptop")).toBeNull();
  });

  it("passes Back only to a full-page surface", () => {
    const returnToApp = vi.fn();
    function SchedulePage({ onBack }: TabSurfaceProps) {
      return onBack ? <button type="button" onClick={onBack}>Back to app</button> : null;
    }
    registerTabSurface({ id: "schedules", kind: "builtin", path: "__schedules__", component: SchedulePage, page: true });
    registerTabSurface({ id: "brain", kind: "builtin", path: "__brain__", component: SchedulePage });
    const props = { active: true, onPageBack: returnToApp };
    const { rerender } = render(<WebTabSurface win={win("__schedules__")} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(returnToApp).toHaveBeenCalledOnce();

    rerender(<WebTabSurface win={win("__brain__")} {...props} />);
    expect(screen.queryByRole("button", { name: "Back to app" })).toBeNull();
  });

  it("an installed app still uses AppViewer", () => {
    render(<WebTabSurface win={win("apps/notes/index.html")} active />);
    expect(screen.getByText("appviewer:apps/notes/index.html")).toBeInTheDocument();
  });

  // Fault: an app asking for Web Desktop from inside Studio only changed the Desktop mode, so the user stayed in Studio.
  it("an app's request for a Desktop/Canvas destination leaves Studio", async () => {
    const { OS_VIEW_DESTINATION_PATHS } = await import("@matrix-os/contracts");
    const { useWebStudioView } = await import("../../shell/src/stores/studio/studio-shell");
    const { fireEvent } = await import("@testing-library/react");
    expect(OS_VIEW_DESTINATION_PATHS.desktop).toBe("__os-view-desktop__");
    useWebStudioView.getState().setScope("test-owner");
    useWebStudioView.getState().enter("test-owner");
    render(<WebTabSurface win={win("apps/notes/index.html")} active />);
    fireEvent.click(screen.getByRole("button", { name: "open desktop" }));
    expect(useWebStudioView.getState().active).toBe(false);
    useWebStudioView.getState().setScope(null);
  });
});
