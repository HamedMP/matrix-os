// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFixtureControlTowerClient } from "../../../packages/ui/src/control-tower/fixture-client";
import {
  isBuiltInAppPath, isRestorableBuiltInAppPath, normalizeBuiltInAppPath, normalizeBuiltInLayoutWindow,
} from "../../../shell/src/lib/builtin-apps";
import type { AppWindow } from "../../../shell/src/hooks/useWindowManager";

const appViewerRender = vi.hoisted(() => vi.fn());
const fixture = vi.hoisted(() => ({ client: null as null | ReturnType<typeof import("../../../packages/ui/src/control-tower/fixture-client").createFixtureControlTowerClient> }));

vi.mock("../../../shell/src/components/control-tower/shell-control-tower-client.js", () => ({
  createShellControlTowerClient: () => fixture.client,
}));
vi.mock("../../../shell/src/components/AppViewer.js", () => ({
  AppViewer: (props: { path: string }) => { appViewerRender(props); return <iframe title="App iframe" />; },
}));
vi.mock("../../../shell/src/components/canvas/CanvasAppViewer.js", () => ({
  CanvasAppViewer: (props: { path: string }) => { appViewerRender(props); return <iframe title="App iframe" />; },
}));
vi.mock("../../../shell/src/components/terminal/TerminalApp.js", () => ({ TerminalApp: () => null }));
vi.mock("../../../shell/src/components/file-browser/FileBrowser.js", () => ({ FileBrowser: () => null }));
vi.mock("../../../shell/src/components/preview-window/PreviewWindow.js", () => ({ PreviewWindow: () => null }));
vi.mock("../../../shell/src/components/ChatApp.js", () => ({ ChatApp: () => null }));
vi.mock("../../../shell/src/components/app-sites/AppSiteButton.js", () => ({ AppSiteButton: () => null }));

import { DesktopWindow } from "../../../shell/src/components/desktop/DesktopWindow";
import { CanvasWindow } from "../../../shell/src/components/canvas/CanvasWindow";

const controlTowerWindow: AppWindow = {
  id: "win-control-tower", title: "Control Tower", path: "__control-tower__", x: 40, y: 40, width: 1100, height: 720, minimized: false, zIndex: 1,
};

function renderDesktopWindow() {
  const noop = vi.fn();
  return render(<DesktopWindow win={controlTowerWindow} dockPosition="bottom" fullscreenWindowId={null} interacting={false}
    minimizingIds={new Set()} onAnimateMinimize={noop} onCloseWindow={noop} onDragEnd={noop} onDragMove={noop} onDragStart={noop}
    onFocusWindow={noop} onOpenWindow={noop} onResizeInteractionChange={noop} onToggleFullscreen={noop} topInset={38} />);
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
});

beforeEach(() => {
  fixture.client = createFixtureControlTowerClient();
  appViewerRender.mockClear();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("Control Tower built-in", () => {
  it("is a restorable built-in with its own title and aliases", () => {
    expect(isBuiltInAppPath("__control-tower__")).toBe(true);
    expect(isRestorableBuiltInAppPath("__control-tower__")).toBe(true);
    expect(normalizeBuiltInAppPath("control-tower")).toBe("__control-tower__");
    expect(normalizeBuiltInLayoutWindow({ path: "__control-tower__", title: "old", x: 0, y: 0, width: 900, height: 640, state: "normal" }))
      .toMatchObject({ path: "__control-tower__", title: "Control Tower" });
  });

  it("renders in a Web Desktop window and never falls through to the app viewer", async () => {
    renderDesktopWindow();
    expect(await screen.findByRole("region", { name: /^Implement/ })).toBeTruthy();
    expect(appViewerRender).not.toHaveBeenCalled();
    expect(screen.queryByTitle("App iframe")).toBeNull();
  });

  it("renders in a Web Canvas window and never falls through to the app viewer", async () => {
    render(<CanvasWindow win={controlTowerWindow} />);
    expect(await screen.findByRole("region", { name: /^Implement/ })).toBeTruthy();
    expect(appViewerRender).not.toHaveBeenCalled();
  });

  it("keeps the selected run when switching from Web Desktop to Web Canvas", async () => {
    const desktop = renderDesktopWindow();
    fireEvent.click(await screen.findByRole("button", { name: /MOS-41/ }));
    await screen.findByRole("region", { name: /Run MOS-41/ });
    desktop.unmount();
    render(<CanvasWindow win={controlTowerWindow} />);
    expect(await screen.findByRole("region", { name: /Run MOS-41/ })).toBeTruthy();
  });
});
