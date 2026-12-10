// @vitest-environment jsdom
import React, { isValidElement, type ReactElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * B-14 on Electron Desktop (WS-3 registers the tab): the preview page loads through the port's computer the
 * way the routed Browser does, ⌘↵ opens it in a full Browser tab, and WS-15's simulator passes through.
 */
const request = vi.hoisted(() => vi.fn(() => 1));
const openTab = vi.hoisted(() => vi.fn());
vi.mock("../../desktop/src/renderer/src/features/embeds/EmbedHost", () => ({ default: (props: Record<string, unknown>) => <div data-testid="embed" data-props={JSON.stringify(props)} /> }));
vi.mock("../../desktop/src/renderer/src/stores/browser-navigation", () => ({ useBrowserNavigation: { getState: () => ({ request }) } }));
vi.mock("../../desktop/src/renderer/src/stores/tabs", () => ({ useTabs: { getState: () => ({ openTab }) } }));
const { createDesktopBrowserPreviewSource } = await import("../../desktop/src/renderer/src/features/browser/browser-preview-source");

const context = (computerId: string | null) => ({ computerId, projectPath: "projects/app", openFile: vi.fn() });
const ports = vi.fn(async () => []);
afterEach(() => { cleanup(); request.mockClear(); openTab.mockClear(); });

function pageProps(node: React.ReactNode) {
  render(<>{node}</>);
  return JSON.parse(screen.getByTestId("embed").getAttribute("data-props")!) as Record<string, unknown>;
}

describe("createDesktopBrowserPreviewSource", () => {
  it("routes a Matrix computer's preview through that computer, like the routed Browser", () => {
    const source = createDesktopBrowserPreviewSource({ ports });
    expect(pageProps(source.renderPage(context("computer:primary"), "http://localhost:5173/"))).toMatchObject({ kind: "browser", url: "http://localhost:5173/", route: "primary", active: true });
  });

  it("loads this computer's preview directly", () => {
    const props = pageProps(createDesktopBrowserPreviewSource({ ports }).renderPage(context("local"), "http://localhost:3000/"));
    expect(props).toMatchObject({ kind: "browser", url: "http://localhost:3000/" });
    expect(props.route).toBeUndefined();
  });

  it("says an SSH computer's preview can't be shown instead of loading this Mac's localhost", () => {
    render(<>{createDesktopBrowserPreviewSource({ ports }).renderPage(context("ssh:build-box"), "http://localhost:8080/")}</>);
    expect(screen.queryByTestId("embed")).toBeNull();
    expect(screen.getByText(/can't preview pages on SSH computers yet/i)).toBeTruthy();
  });

  it("promotes the preview to a full Browser tab at its URL", () => {
    createDesktopBrowserPreviewSource({ ports }).onPromote(context("computer:primary"), "http://localhost:5173/");
    expect(request).toHaveBeenCalledWith("http://localhost:5173/");
    expect(openTab).toHaveBeenCalledWith({ kind: "browser", title: "Browser" });
  });

  it("passes WS-3's ports and WS-15's simulator through", () => {
    const simulator = ({ active }: { active: boolean }) => <p>{active ? "on" : "off"}</p>;
    const source = createDesktopBrowserPreviewSource({ ports, renderLocalSimulator: simulator });
    expect(source.ports).toBe(ports);
    expect(source.renderLocalSimulator).toBe(simulator);
    expect(createDesktopBrowserPreviewSource({ ports }).renderLocalSimulator).toBeUndefined();
    expect(isValidElement(source.renderPage(context("local"), "http://localhost/") as ReactElement)).toBe(true);
  });
});
