// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * B-14 on Web Desktop and Web Canvas (WS-3 registers the tab): Web streams the computer's Chrome (PE-1),
 * so the preview is that stream, and ⌘↵ opens the streamed Browser tab on the same computer.
 */
const openTab = vi.hoisted(() => vi.fn());
vi.mock("../../shell/src/components/RemoteBrowserView", () => ({ RemoteBrowserView: (props: Record<string, unknown>) => <div data-testid="stream" data-props={JSON.stringify(props)} /> }));
vi.mock("@matrix-os/ui/studio", () => ({ studioHost: { host: { openTab } } }));
const { createWebBrowserPreviewSource } = await import("../../shell/src/components/browser-app/browser-preview-source");

const context = (computerId: string | null) => ({ computerId, projectPath: "projects/app", openFile: vi.fn() });
const ports = vi.fn(async () => []);
afterEach(() => { cleanup(); openTab.mockClear(); });

describe("createWebBrowserPreviewSource", () => {
  it("shows the computer's streamed Chrome (PE-1)", () => {
    render(<>{createWebBrowserPreviewSource({ ports }).renderPage(context("computer:primary"), "http://localhost:5173/")}</>);
    expect(JSON.parse(screen.getByTestId("stream").getAttribute("data-props")!)).toMatchObject({ surface: "browser", active: true, chrome: "embedded" });
  });

  it("promotes to the Browser tab on the same computer", () => {
    createWebBrowserPreviewSource({ ports }).onPromote(context("computer:staging"), "http://localhost:5173/");
    expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:staging", path: "__browser__" }, { title: "Browser" });
  });

  it("promotes to this computer's Browser when the panel has no computer, and passes ports through", () => {
    const source = createWebBrowserPreviewSource({ ports });
    source.onPromote(context(null), "http://localhost:5173/");
    expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__browser__" }, { title: "Browser" });
    expect(source.ports).toBe(ports);
    expect(source.renderLocalSimulator).toBeUndefined();
  });
});
