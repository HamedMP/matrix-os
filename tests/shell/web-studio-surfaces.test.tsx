// @vitest-environment jsdom
// Outcome: a Studio tab for a built-in opens the real surface, never an AppViewer `/files/__…` request.
// Faults detected: `__terminal__`/`__file-browser__`/registered `__name__` paths falling through to AppViewer.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/AppViewer", () => ({ AppViewer: ({ path, onOpenApp }: { path: string; onOpenApp?: (name: string, path: string) => void }) => <div>{`appviewer:${path}`}<button type="button" onClick={() => onOpenApp?.("Desktop", "__os-view-desktop__")}>open desktop</button></div> }));
vi.mock("@/components/terminal/TerminalApp", () => ({ TerminalApp: ({ sessionList }: { sessionList?: boolean }) => <div data-session-list={String(sessionList)}>terminal</div> }));
vi.mock("@/components/file-browser/FileBrowser", () => ({ FileBrowser: () => <div>files</div> }));
vi.mock("@/components/preview-window/PreviewWindow", () => ({ PreviewWindow: () => <div>preview</div> }));
vi.mock("@/components/system-activity/ActivityMonitorApp", () => ({ ActivityMonitorApp: () => <div>activity</div> }));
vi.mock("@/components/studio/WebChatSurface", () => ({ WebChatSurface: () => <div>chat</div> }));
let academyEnabled = true;
vi.mock("@/components/studio/use-shell-studio-flags", () => ({
  useShellFlagLookup: () => (flag: string) => flag === "studio_v2_academy" && academyEnabled,
}));

import { registerTabSurface, StudioPageBackContext, tabSurfaces } from "@matrix-os/ui/studio";
import { WebTabSurface } from "../../shell/src/components/studio/WebTabSurfaces";

afterEach(() => { cleanup(); tabSurfaces.clear(); academyEnabled = true; });

const win = (path: string) => ({ id: "w", title: "t", path, x: 0, y: 0, width: 1, height: 1, minimized: false, zIndex: 1 });

describe("Web Studio tab surfaces", () => {
  it.each([["__terminal__", "terminal"], ["__terminal__:main", "terminal"], ["__file-browser__", "files"], ["__preview-window__", "preview"]])("%s renders %s", (path, text) => {
    render(<WebTabSurface win={win(path)} active />);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText(/^appviewer:/)).toBeNull();
  });

  // Fault: the Terminal tab repeated Studio's sidebar with its own session list (Figma 3b.1 has none).
  it("a Studio Terminal tab hides the Terminal's own session list", () => {
    render(<WebTabSurface win={win("__terminal__")} active />);
    expect(screen.getByText("terminal")).toHaveAttribute("data-session-list", "false");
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

  it("keeps Back to app when an active full-page surface is turned off", () => {
    registerTabSurface({ id: "academy", kind: "builtin", path: "__academy__", flag: "studio_v2_academy", page: true, component: () => <div>Academy</div> });
    const back = vi.fn();
    const page = () => <StudioPageBackContext.Provider value={back}><WebTabSurface win={win("__academy__")} active /></StudioPageBackContext.Provider>;
    const view = render(page());
    expect(screen.getByText("Academy")).toBeInTheDocument();
    academyEnabled = false;
    view.rerender(page());
    expect(screen.getByText("This page isn't available")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to app" }));
    expect(back).toHaveBeenCalledOnce();
  });

  // Fault: Web rebuilt the ref from the path alone, so a tab opened with params (Factory run's ticketId,
  // Team's organizationId) rendered "Run unavailable" / the personal state.
  it("a registered surface receives the params of the ref it was opened with", async () => {
    const { rememberWebBuiltinRef } = await import("../../shell/src/components/studio/web-studio-model");
    registerTabSurface({ id: "run", kind: "builtin", path: "__factory-run-preview__",
      component: ({ tabRef }) => <div>{`ticket:${tabRef.kind === "builtin" ? String(tabRef.params?.ticketId ?? "") : ""}`}</div> });
    rememberWebBuiltinRef({ kind: "builtin", computerId: "local", path: "__factory-run-preview__", params: { ticketId: "ENG-812" } });
    render(<WebTabSurface win={win("__factory-run-preview__")} active />);
    expect(screen.getByText("ticket:ENG-812")).toBeInTheDocument();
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
    useWebStudioView.getState().setScope("fixture-owner");
    useWebStudioView.getState().enter("fixture-owner");
    try {
      render(<WebTabSurface win={win("apps/notes/index.html")} active />);
      fireEvent.click(screen.getByRole("button", { name: "open desktop" }));
      expect(useWebStudioView.getState().active).toBe(false);
    } finally {
      useWebStudioView.getState().setScope(null);
    }
  });
});
