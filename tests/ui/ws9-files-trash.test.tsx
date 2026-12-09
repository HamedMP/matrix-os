// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { fileDelete } from "../../packages/gateway/src/trash.js";
import {
  FilesExplorer,
  clearFilesListingCacheForTests,
  createGatewayFilesProvider,
  type FilesComputer,
  type FilesProvider,
} from "../../packages/ui/src/files";

/**
 * Figma 36.1 `3151:102833` and spec 2787 F-1: the Files sidebar ends with Trash. It lists what was
 * moved to Trash on that computer, puts an item back where it was, and empties Trash after a confirm.
 */
function gatewayProvider(homePath: string): FilesProvider {
  const app = new Hono();
  registerFileRoutes(app, { homePath });
  return createGatewayFilesProvider("http://gateway.test", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    return app.request(`${url.pathname}${url.search}`, { method: init?.method, headers: init?.headers, body: init?.body });
  }) as typeof fetch);
}

let home: string;
const main = (provider = gatewayProvider(home)): FilesComputer => ({ id: "computer:main", name: "Main computer", kind: "cloud", status: "online", provider });

beforeEach(async () => {
  clearFilesListingCacheForTests();
  home = mkdtempSync(join(tmpdir(), "ws9-files-trash-"));
  mkdirSync(join(home, "notes"));
  writeFileSync(join(home, "notes", "plan.md"), "plan");
  writeFileSync(join(home, "readme.md"), "# Hi");
  expect((await fileDelete(home, "notes/plan.md", { withUndo: true })).ok).toBe(true);
});

afterEach(() => {
  cleanup();
  rmSync(home, { recursive: true, force: true });
});

async function openTrash() {
  const sidebar = await screen.findByRole("navigation", { name: "Files sidebar" });
  fireEvent.click(within(sidebar).getByRole("button", { name: "Trash" }));
  return screen.findByRole("region", { name: "Trash on Main computer" });
}

describe("Files Trash (Figma 36.1)", () => {
  it("lists what was moved to Trash with where it came from", async () => {
    render(<FilesExplorer computers={[main()]} />);
    const trash = await openTrash();

    const row = await within(trash).findByRole("listitem", { name: "plan.md" });
    expect(row.textContent).toContain("notes");
    expect(within(row).getByRole("button", { name: "Put back plan.md" })).toBeTruthy();
  });

  it("puts an item back where it was", async () => {
    render(<FilesExplorer computers={[main()]} />);
    const trash = await openTrash();

    fireEvent.click(await within(trash).findByRole("button", { name: "Put back plan.md" }));
    await waitFor(() => expect(readFileSync(join(home, "notes", "plan.md"), "utf8")).toBe("plan"));
    expect(await within(trash).findByText("Trash is empty")).toBeTruthy();
  });

  it("keeps the item in Trash when something already sits at its old place", async () => {
    writeFileSync(join(home, "notes", "plan.md"), "newer");
    render(<FilesExplorer computers={[main()]} />);
    const trash = await openTrash();

    fireEvent.click(await within(trash).findByRole("button", { name: "Put back plan.md" }));
    expect((await within(trash).findByRole("status", { name: "Trash notice" })).textContent)
      .toBe("Something is already at notes/plan.md. Move or rename it, then put this back.");
    expect(readFileSync(join(home, "notes", "plan.md"), "utf8")).toBe("newer");
    expect(within(trash).getByRole("listitem", { name: "plan.md" })).toBeTruthy();
  });

  it("empties Trash only after a confirm", async () => {
    render(<FilesExplorer computers={[main()]} />);
    const trash = await openTrash();
    await within(trash).findByRole("listitem", { name: "plan.md" });

    fireEvent.click(within(trash).getByRole("button", { name: "Empty Trash" }));
    expect(within(trash).getByRole("listitem", { name: "plan.md" })).toBeTruthy();
    fireEvent.click(within(trash).getByRole("button", { name: "Cancel" }));
    expect(within(trash).getByRole("listitem", { name: "plan.md" })).toBeTruthy();

    fireEvent.click(within(trash).getByRole("button", { name: "Empty Trash" }));
    fireEvent.click(within(trash).getByRole("button", { name: "Delete 1 item forever" }));
    expect(await within(trash).findByText("Trash is empty")).toBeTruthy();
    expect(existsSync(join(home, ".trash"))).toBe(true);
    expect(within(trash).queryByRole("listitem")).toBeNull();
  });

  it("shows no Trash row for a computer without Trash", async () => {
    const { trash: _trash, ...withoutTrash } = gatewayProvider(home);
    render(<FilesExplorer computers={[main(withoutTrash)]} />);
    const sidebar = await screen.findByRole("navigation", { name: "Files sidebar" });

    expect(within(sidebar).queryByRole("button", { name: "Trash" })).toBeNull();
  });
});
