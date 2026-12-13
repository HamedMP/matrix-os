// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { FilesExplorer, clearFilesListingCacheForTests, createGatewayFilesProvider, type FilesComputer } from "../../packages/ui/src/files";
import { FilesSidebarSlot } from "../../packages/ui/src/files/files-sidebar-slot";

// Hamed 2026-12-13: in Studio the Files page showed two sidebars (Studio's computers and agents, then Files' own).
// With Studio's Files sidebar slot mounted, Files puts its places there with the computer switcher on top.
// Faults caught: both sidebars shown, the computer list kept instead of a switcher, switching not moving the listing,
// and Files losing its own sidebar outside Studio.
let homePath: string;
function computer(id: string, name: string): FilesComputer {
  const app = new Hono();
  registerFileRoutes(app, { homePath });
  const provider = createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return app.request(`${url.pathname}${url.search}`, { method: init?.method });
  }) as typeof fetch);
  return { id, name, kind: id === "local" ? "this_mac" : "cloud", status: "online", provider };
}

beforeEach(() => {
  clearFilesListingCacheForTests();
  homePath = mkdtempSync(join(tmpdir(), "files-slot-"));
  mkdirSync(join(homePath, "docs"));
});
afterEach(() => {
  cleanup();
  rmSync(homePath, { recursive: true, force: true });
});

describe("Files in Studio's sidebar", () => {
  it("moves its places into the slot with a computer switcher on top", async () => {
    render(<><aside data-testid="studio-sidebar"><FilesSidebarSlot /></aside>
      <FilesExplorer computers={[computer("computer:main", "Main computer"), computer("local", "This computer")]} /></>);
    const aside = screen.getByTestId("studio-sidebar");
    const nav = await within(aside).findByRole("navigation", { name: "Files sidebar" });
    expect(screen.getAllByRole("navigation", { name: "Files sidebar" })).toHaveLength(1);
    // Hamed 2026-12-13: a Computers list like Studio's own sidebar, not a menu.
    const computers = within(nav).getByRole("region", { name: "Computers" });
    expect(nav.firstElementChild).toBe(computers);
    expect(within(computers).getByRole("button", { name: "Main computer, online" })).toHaveProperty("ariaPressed", "true");
    fireEvent.click(within(computers).getByRole("button", { name: "This computer, online" }));
    await waitFor(() => expect(within(computers).getByRole("button", { name: "This computer, online" }).getAttribute("aria-pressed")).toBe("true"));
    expect(within(nav).getAllByText("Computers")).toHaveLength(1);
    expect(within(nav).getByRole("button", { name: /Home/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide sidebar" })).toBeNull();
  });

  it("keeps its own sidebar when Studio has no slot", async () => {
    render(<FilesExplorer computers={[computer("computer:main", "Main computer")]} />);
    const nav = await screen.findByRole("navigation", { name: "Files sidebar" });
    expect(within(nav).getByText("Computers")).toBeTruthy();
  });
});
