// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserApp, type BrowserComputer, type BrowserLibrary } from "../../packages/ui/src/browser-app/BrowserApp";

/**
 * Figma 37.2 `3149:103693`: the Browser toolbar opens a Library pane on the left with Bookmarks,
 * History and Downloads. Downloads say which computer saved them and point to Files.
 */
const computers: BrowserComputer[] = [
  { id: "build", name: "build-server", kind: "ssh", status: "online", streamed: false },
  { id: "mac", name: "This computer", kind: "this_mac", status: "online", streamed: false },
];

function fixtureLibrary(overrides: Partial<BrowserLibrary> = {}): BrowserLibrary {
  return {
    bookmarks: async () => [{ id: "b1", title: "Grafana", url: "http://localhost:3000/", computerId: "build" }],
    history: async () => [{ id: "h1", title: "Weeknight recipes", url: "http://localhost:5173/recipes", computerId: "build", at: "2026-12-09T09:40:00.000Z" }],
    downloads: async () => [
      { id: "d1", name: "invoices-nov.zip", size: 12_000_000, computerId: "build", path: "Downloads/invoices-nov.zip" },
      { id: "d2", name: "orzo-photo.webp", size: 240_000, computerId: "mac", path: "Downloads/orzo-photo.webp" },
    ],
    openDownloadsInFiles: vi.fn(),
    ...overrides,
  };
}

function renderBrowser(library?: BrowserLibrary) {
  return render(
    <BrowserApp
      computers={computers}
      platform="electron"
      renderStreamed={() => null}
      renderPage={(tab) => <div data-testid="page">{tab.url}</div>}
      initialUrl="http://localhost:5173/recipes"
      library={library}
    />,
  );
}

afterEach(cleanup);

describe("Browser library (Figma 37.2)", () => {
  it("opens the Library pane from the toolbar with Bookmarks, History and Downloads tabs", async () => {
    renderBrowser(fixtureLibrary());

    const toggle = screen.getByRole("button", { name: "Library" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    const pane = screen.getByRole("complementary", { name: "Library" });
    const tabs = within(pane).getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Bookmarks", "History", "Downloads"]);
    expect(await within(pane).findByRole("button", { name: /Grafana/ })).toBeTruthy();
    // The pane sits left of the page.
    expect(pane.compareDocumentPosition(screen.getByTestId("page")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows downloads with size and the computer that saved them, and opens them in Files", async () => {
    const library = fixtureLibrary();
    renderBrowser(library);

    fireEvent.click(screen.getByRole("button", { name: "Downloads" }));
    const pane = screen.getByRole("complementary", { name: "Library" });
    expect(within(pane).getByRole("tab", { name: "Downloads" }).getAttribute("aria-selected")).toBe("true");
    const row = await within(pane).findByRole("listitem", { name: "invoices-nov.zip" });
    expect(row.textContent).toContain("12 MB · saved on build-server");
    expect(within(pane).getByRole("listitem", { name: "orzo-photo.webp" }).textContent).toContain("240 KB · saved on This computer");
    expect(within(pane).getByText("Downloads save to the routing computer. Move them with Files.")).toBeTruthy();

    fireEvent.click(within(pane).getByRole("button", { name: "Open in Files" }));
    expect(library.openDownloadsInFiles).toHaveBeenCalledOnce();
  });

  it("opens a history entry in the current tab on the computer it was visited through", async () => {
    renderBrowser(fixtureLibrary({
      history: async () => [{ id: "h2", title: "Docs", url: "http://localhost:4000/docs", computerId: "mac" }],
    }));

    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    const pane = screen.getByRole("complementary", { name: "Library" });
    fireEvent.click(within(pane).getByRole("tab", { name: "History" }));
    fireEvent.click(await within(pane).findByRole("button", { name: /Docs/ }));

    expect(screen.getByTestId("page").textContent).toBe("http://localhost:4000/docs");
    const browserTabs = screen.getByRole("tablist", { name: "Browser tabs" });
    expect(within(browserTabs).getByRole("tab", { selected: true }).textContent).toContain("via This computer");
  });

  it("says when a list is empty", async () => {
    renderBrowser(fixtureLibrary({ bookmarks: async () => [] }));

    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    expect(await screen.findByText("No bookmarks yet")).toBeTruthy();
  });

  it("offers no Library without a library source", () => {
    renderBrowser();

    expect(screen.queryByRole("button", { name: "Library" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Downloads" })).toBeNull();
  });
});
