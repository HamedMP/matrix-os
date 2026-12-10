// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWs9RightPanelTabs, type StudioRightPanelContext, type Ws9BrowserPreviewSource } from "../../packages/ui/src/files/right-panel-tabs";

/**
 * Figma 3b.15 `3062:17329` (spec 2787 B-14): the Studio right panel's Browser preview shows the active
 * computer's dev server next to its terminal, ⌘↵ promotes it to a full Browser tab, and (Electron only,
 * 17.5) a local simulator target renders WS-15's injected component.
 */
const context: StudioRightPanelContext = { computerId: "main", projectPath: "projects/kiki", activeTab: null, openFile: vi.fn() } as never;

function source(overrides: Partial<Ws9BrowserPreviewSource> = {}): Ws9BrowserPreviewSource {
  return {
    ports: async () => [{ port: 5173, label: "dev server", url: "http://localhost:5173/recipes" }, { port: 3000, label: "api", url: "http://localhost:3000/" }],
    renderPage: (_context, url) => <div data-testid="preview-page">{url}</div>,
    onPromote: vi.fn(),
    console: () => ({ errors: 0, warnings: 2 }),
    ...overrides,
  };
}

function previewTab(browserPreview?: Ws9BrowserPreviewSource) {
  return createWs9RightPanelTabs({ computerFor: () => null, browserPreview }).find((tab) => tab.id === "browser-preview");
}

afterEach(cleanup);

describe("Studio right panel · Browser preview (B-14)", () => {
  it("registers a Preview tab behind studio_v2_ws9 only with a preview source", () => {
    expect(previewTab()).toBeUndefined();
    expect(previewTab(source())).toMatchObject({ id: "browser-preview", label: "Preview", flag: "studio_v2_ws9" });
  });

  it("previews the first dev server with its URL, label and console summary", async () => {
    const Tab = previewTab(source())!.component;
    render(<Tab context={context} />);

    expect(screen.getByText("Looking for dev servers…")).toBeTruthy();
    expect((await screen.findByTestId("preview-page")).textContent).toBe("http://localhost:5173/recipes");
    const bar = screen.getByRole("toolbar", { name: "Preview" });
    expect(within(bar).getByText("localhost:5173/recipes")).toBeTruthy();
    expect(within(bar).getByText("dev server")).toBeTruthy();
    expect(screen.getByText("0 errors · 2 warnings")).toBeTruthy();
    // The platform's own key (3b.15 review: '⌘↵' showed on Linux). jsdom isn't a Mac.
    expect(screen.getByText("Opens in a tab with Ctrl+Enter")).toBeTruthy();
  });

  it("offers the shortcut only while there is a dev server to open", async () => {
    const Tab = previewTab(source({ ports: async () => [] }))!.component;
    render(<Tab context={context} />);
    expect(await screen.findByText("No dev server is running on this computer.")).toBeTruthy();
    expect(screen.queryByText(/Opens in a tab with/)).toBeNull();
  });

  it("switches to another dev server target", async () => {
    const Tab = previewTab(source())!.component;
    render(<Tab context={context} />);
    await screen.findByTestId("preview-page");

    fireEvent.keyDown(screen.getByRole("button", { name: "Dev server: dev server" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "api · localhost:3000" }));
    expect(screen.getByTestId("preview-page").textContent).toBe("http://localhost:3000/");
  });

  it("promotes the preview to a full Browser tab with ⌘↵ or the open button", async () => {
    const preview = source();
    const Tab = previewTab(preview)!.component;
    render(<Tab context={context} />);
    await screen.findByTestId("preview-page");

    fireEvent.keyDown(screen.getByRole("region", { name: "Browser preview" }), { key: "Enter", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Open in a Browser tab" }));
    expect(preview.onPromote).toHaveBeenCalledTimes(2);
    expect(preview.onPromote).toHaveBeenCalledWith(context, "http://localhost:5173/recipes");
  });

  // QA 3b.15 (t1jb, ws9-chat7): Figma shows the device/viewport toggle beside open-out on every host. Without a
  // local simulator it sizes the page to a phone and back.
  it("toggles the page between desktop and phone width beside open-out when there is no simulator", async () => {
    const Tab = previewTab(source())!.component;
    render(<Tab context={context} />);
    await screen.findByTestId("preview-page");
    const bar = screen.getByRole("toolbar", { name: "Preview" });
    const buttons = within(bar).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(buttons.slice(-2)).toEqual(["Phone size", "Open in a Browser tab"]);
    const toggle = within(bar).getByRole("button", { name: "Phone size" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector("[data-preview-viewport]")?.getAttribute("data-preview-viewport")).toBe("desktop");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("[data-preview-viewport]")?.getAttribute("data-preview-viewport")).toBe("phone");
    expect((await screen.findByTestId("preview-page")).textContent).toBe("http://localhost:5173/recipes");
  });

  it("offers the local simulator only when the host injects it, and renders it active", async () => {
    const renderLocalSimulator = vi.fn(({ active }: { active: boolean }) => <div data-testid="simulator">{String(active)}</div>);
    const Tab = previewTab(source({ renderLocalSimulator }))!.component;
    render(<Tab context={context} />);
    await screen.findByTestId("preview-page");

    const toggle = () => screen.getByRole("button", { name: "Local simulator" });
    expect(toggle().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle());
    expect(toggle().getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("simulator").textContent).toBe("true");
    expect(screen.queryByTestId("preview-page")).toBeNull();
    // Only `active` crosses to the local renderer: no computer, project or URL.
    expect(renderLocalSimulator).toHaveBeenLastCalledWith({ active: true });
    // Back to the dev server: the simulator unmounts.
    fireEvent.click(toggle());
    expect(screen.queryByTestId("simulator")).toBeNull();
    expect(screen.getByTestId("preview-page")).toBeTruthy();
  });

  it("leaves the simulator's own header as the only header, with just the target toggle beside it (17.5)", async () => {
    const Tab = previewTab(source({ renderLocalSimulator: () => <header data-testid="sim-header">iPhone 16 · iOS 18.2</header> }))!.component;
    render(<Tab context={context} />);
    await screen.findByTestId("preview-page");

    fireEvent.click(screen.getByRole("button", { name: "Local simulator" }));
    expect(screen.queryByRole("toolbar", { name: "Preview" })).toBeNull();
    for (const name of ["Back", "Reload", "Open in a Browser tab"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.queryByText("Opens in a tab with ⌘↵")).toBeNull();
    const toggle = screen.getByRole("button", { name: "Local simulator" });
    expect(toggle.closest("[data-preview-target-toggle]")?.className).toContain("right-2");
    expect(screen.getByTestId("sim-header")).toBeTruthy();
  });

  it("has no local simulator target on Web", async () => {
    const Tab = previewTab(source())!.component;
    render(<Tab context={context} />);
    await screen.findByTestId("preview-page");
    expect(screen.queryByRole("button", { name: "Local simulator" })).toBeNull();
  });

  it("says when the computer runs no dev server (WS-3's studioPortsFor until 17.3 Ports lands)", async () => {
    const Tab = previewTab(source({ ports: async () => [] }))!.component;
    render(<Tab context={context} />);
    expect(await screen.findByText("No dev server is running on this computer.")).toBeTruthy();
  });

  it("says when the dev servers couldn't be checked", async () => {
    const Tab = previewTab(source({ ports: async () => { throw new Error("offline"); } }))!.component;
    render(<Tab context={context} />);
    expect(await screen.findByText("Couldn't check for dev servers.")).toBeTruthy();
  });
});
