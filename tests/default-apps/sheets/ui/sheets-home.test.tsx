// @vitest-environment jsdom
/**
 * The Sheets home (spec 2788 HOME-1, HOME-2, HOME-5; Figma H.2, H.5) behind
 * `studio_v2 && studio_v2_office`: the flag picks the home or the shipped
 * start screen, the H.5 empty state has one primary action plus Import CSV,
 * the old recents slot is imported once, and opens reach the office home.
 * Renderer tests: the bridge is faked.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfficeHomeItem } from "../../../../home/apps/_shared/matrix-os";
import { ToastProvider } from "../../../../home/apps/_shared/office-ui";
import { clearOfficeHomeMemory } from "../../../../home/apps/_shared/office-ui/home/office-home-client";
import { SheetsApp } from "../../../../home/apps/sheets/src/ui/SheetsApp";
import { OfficeHomeTouchRequestSchema } from "../../../../packages/contracts/src/office-home";
import { settle } from "../session/fakes";
import { FakeBridge, renderApp, workbookBytes } from "./harness";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); });

let uuid = 0;
function row(path: string): OfficeHomeItem {
  uuid++;
  return {
    id: `00000000-0000-4000-8000-${String(uuid).padStart(12, "0")}`, app: "sheets", path, name: path.split("/").pop() as string,
    source: "matrix_home", sourceLabel: "Matrix home", lastOpenedAt: new Date().toISOString(), lastEditedAt: null, lastEditedBy: null,
    pinnedAt: null, anchor: null, revisionCount: null, trackChanges: null, state: "ok", revision: 1,
  };
}

function withOfficeHome(bridge: FakeBridge, flag: boolean | null, rows: OfficeHomeItem[] = []) {
  const calls = { imports: [] as unknown[], touches: [] as string[] };
  Object.assign(bridge, {
    features: { office_v2: flag },
    officeHome: {
      enabled: async () => ({ enabled: true }),
      list: async ({ view }: { view: "recent" | "pinned" }) => {
        const pinned = rows.filter((item) => item.pinnedAt !== null);
        return { items: view === "pinned" ? pinned : rows, nextCursor: null,
          counts: { pinned: pinned.length, shared: null, org: null, trash: null }, asOf: new Date().toISOString() };
      },
      touch: async ({ path }: { path: string }) => { calls.touches.push(path); return { item: row(path) }; },
      pin: async () => { throw new Error("not used"); },
      remove: async () => ({ removed: true, revision: 2 }),
      import: async (entries: unknown[]) => { calls.imports.push(entries); return { imported: entries.length }; },
      thumbnail: async () => ({ thumbnail: { kind: "sheet", cols: 2, rows: 2, filled: "1111", headerRow: true } }),
    },
  });
  return calls;
}

describe("Sheets home flag (HOME-1)", () => {
  // Fault: an undecided or off flag shows the new home.
  it("renders the shipped start screen while the flag is undecided or off", async () => {
    await renderApp((bridge) => { withOfficeHome(bridge, null, [row("model.xlsx")]); });
    expect(await screen.findByRole("heading", { name: "Recent workbooks" })).toBeTruthy();
    cleanup();
    await renderApp((bridge) => { withOfficeHome(bridge, false, [row("model.xlsx")]); });
    expect(await screen.findByRole("heading", { name: "Recent workbooks" })).toBeTruthy();
  });

  // Fault: the flag on keeps the shipped start screen.
  it("renders the H.2 home with the flag on", async () => {
    await renderApp((bridge) => { withOfficeHome(bridge, true, [row("model.xlsx")]); });
    expect(await screen.findByRole("navigation", { name: "Sheets home" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New workbook" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Recent workbooks" })).toBeNull();
  });
});

describe("Sheets home empty state (HOME-5)", () => {
  // Fault: a fresh owner sees an empty grid that reads as success, or the actions do nothing.
  it("shows No workbooks yet with New workbook and Import CSV", async () => {
    await renderApp((bridge) => { withOfficeHome(bridge, true, []); });
    const region = await screen.findByRole("region", { name: "No workbooks yet" });
    expect(region.textContent).toContain("Start blank, import CSV, or open .xlsx.");
    fireEvent.click(screen.getByRole("button", { name: "Import CSV" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });
});

describe("Sheets recents move to the office home", () => {
  // Fault: the slot import runs more than once or not at all.
  it("imports the old recents slot once", async () => {
    let calls!: ReturnType<typeof withOfficeHome>;
    const app = await renderApp(async (bridge) => {
      calls = withOfficeHome(bridge, true, []);
      await bridge.db.bulkInsert("recent_files", [{ slot: "recent", payload: { entries: [{ path: "old.xlsx", name: "old.xlsx", openedAt: "2026-11-01T09:00:00.000Z" }] } }]);
    });
    await waitFor(() => expect(calls.imports).toHaveLength(1));
    await waitFor(() => expect(app.bridge.kv.office_home_migrated).toBeTruthy());
  });

  // Fault: opening a workbook does not reach the office home (no dual-write).
  // Fault (Codex r9 P1 6): a report held until after Home was showing never reached it, so Home kept
  // the old attribution until something else refreshed it.
  it("reads Home again when a held report settles after Home is showing", async () => {
    const bridge = new FakeBridge();
    withOfficeHome(bridge, true);
    const officeHome = (bridge as unknown as { officeHome: { list: (input: { view: "recent" | "pinned" }) => Promise<unknown>; touch: (input: { path: string }) => Promise<unknown> } }).officeHome;
    const list = vi.fn(officeHome.list);
    officeHome.list = list;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // Only the open/save report is held; the anchor written on leaving settles at once.
    officeHome.touch = async (input) => {
      if ((input as { intent?: string }).intent !== "anchor") await held;
      return { item: row(input.path) };
    };
    bridge.fileStore.put("Budget.xlsx", await workbookBytes());
    bridge.pendingRequest = { path: "Budget.xlsx", requestedAt: new Date(0).toISOString(), nonce: "n1" };
    render(<ToastProvider><SheetsApp bridge={bridge} /></ToastProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Back to Sheets home" }));
    await screen.findByRole("navigation", { name: "Sheets home" });
    await act(async () => { await settle(); });
    const before = list.mock.calls.length;
    await act(async () => { release(); await settle(); });
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
  });

  it("records an opened workbook in the office home", async () => {
    const bridge = new FakeBridge();
    const calls = withOfficeHome(bridge, false);
    bridge.fileStore.put("Budget.xlsx", await workbookBytes());
    bridge.pendingRequest = { path: "Budget.xlsx", requestedAt: new Date(0).toISOString(), nonce: "n1" };
    render(<ToastProvider><SheetsApp bridge={bridge} /></ToastProvider>);
    await act(async () => { await settle(); });
    await waitFor(() => expect(calls.touches).toContain("Budget.xlsx"));
  });
});

describe("Sheets Home edit attribution", () => {
  // Fault: the owner's delayed write reply could take credit for an Assistant edit that committed later.
  it.each(["in-place save", "Save As"] as const)("reports the committed file time after a delayed %s reply", async (mode) => {
    const sourcePath = "Budget.xlsx";
    const saveAs = mode === "Save As";
    const targetPath = saveAs ? "Documents/New Budget.xlsx" : sourcePath;
    const ownerWrittenAt = "2026-11-23T10:00:00.000Z";
    const assistantBytes = await workbookBytes((workbook, sheet) => workbook.setCell(sheet, { row: 0, col: 0 }, "A later Assistant edit"));
    const bridge = new FakeBridge();
    const touches = vi.fn(async (request: { path: string }) => {
      OfficeHomeTouchRequestSchema.parse({ ...request, app: "sheets" });
      return { item: row(request.path) };
    });
    Object.assign(bridge, { features: { office_v2: false }, officeHome: { touch: touches } });
    if (!saveAs) {
      bridge.fileStore.put(sourcePath, await workbookBytes());
      bridge.pendingRequest = { path: sourcePath, requestedAt: new Date(0).toISOString(), nonce: "n1" };
    }
    const originalWrite = bridge.files.write;
    const reply = Promise.withResolvers<void>();
    bridge.files.write = async (...args) => {
      const written = await originalWrite(...args);
      await reply.promise;
      return { ...written, modifiedAt: ownerWrittenAt };
    };

    render(<ToastProvider><SheetsApp bridge={bridge} /></ToastProvider>);
    if (saveAs) fireEvent.click(await screen.findByRole("button", { name: /^Blank workbook/ }));
    const grid = await screen.findByRole("grid");
    act(() => grid.focus());
    fireEvent.keyDown(grid, { key: "9" });
    const input = grid.querySelector("textarea.sg-input__field");
    expect(input).not.toBeNull();
    fireEvent.keyDown(input!, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    if (saveAs) {
      const dialog = await screen.findByRole("dialog", { name: "Save workbook" });
      fireEvent.change(within(dialog).getByLabelText("File name"), { target: { value: "New Budget" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    }

    await waitFor(() => expect(bridge.fileStore.writes.map(({ path }) => path)).toContain(targetPath));
    bridge.fileStore.put(targetPath, assistantBytes);
    await act(async () => reply.resolve());
    await waitFor(() => expect(touches).toHaveBeenCalledWith(expect.objectContaining(
      saveAs
        ? { path: targetPath, intent: "open", edited: true, editedAt: ownerWrittenAt }
        : { path: targetPath, intent: "save", editedAt: ownerWrittenAt },
    )));
    expect(bridge.fileStore.bytes(targetPath)).toEqual(assistantBytes);
  });
});

describe("Sheets Ask a rabbit (HOME-7)", () => {
  // Fault: the request is lost on the way to the new workbook, or something is saved without a click.
  it("opens a new workbook and runs the request in the Assistant without saving", async () => {
    const prompts: string[] = [];
    const app = await renderApp((bridge) => {
      withOfficeHome(bridge, true, [row("model.xlsx")]);
      Object.assign(bridge, {
        capabilities: async () => ({ ai: true }),
        ai: { generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{}" }; } },
      });
    });
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Build a monthly budget" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    await waitFor(() => expect(prompts.some((prompt) => prompt.includes("Build a monthly budget"))).toBe(true));
    expect(app.host.session).not.toBeNull();
    expect(app.bridge.fileStore.writes).toHaveLength(0);
  });

  // Fault (Codex r10 P1 9): a request naming a Home workbook still started a blank workbook.
  it("drafts on an unsaved copy of the Home workbook the request names", async () => {
    const prompts: string[] = [];
    const bytes = await workbookBytes((workbook, sheet) => workbook.setCell(sheet, { row: 0, col: 0 }, "Rent"));
    const app = await renderApp((bridge) => {
      withOfficeHome(bridge, true, [row("model.xlsx"), row("Finance/Budget 2026.xlsx")]);
      bridge.fileStore.put("Finance/Budget 2026.xlsx", bytes);
      Object.assign(bridge, {
        capabilities: async () => ({ ai: true }),
        ai: { generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{}" }; } },
      });
    });
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Add March to Budget 2026" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    await waitFor(() => expect(prompts.some((prompt) => prompt.includes("Add March to Budget 2026"))).toBe(true));
    expect(app.session().getState()).toMatchObject({ path: null, name: "Copy of Budget 2026.xlsx" });
    expect((await screen.findAllByText("Rent")).length).toBeGreaterThan(0);
    expect(app.bridge.fileStore.writes).toHaveLength(0);
  });

  // Fault (Codex P1): an open that wins the race against the rabbit's new workbook gets the rabbit's request.
  it("never runs the request against a workbook that replaced its new one", async () => {
    const prompts: string[] = [];
    const bytes = await workbookBytes();
    const app = await renderApp((bridge) => {
      withOfficeHome(bridge, true, [row("model.xlsx")]);
      bridge.fileStore.put("model.xlsx", bytes);
      Object.assign(bridge, {
        capabilities: async () => ({ ai: true }),
        ai: { generate: async ({ prompt }: { prompt: string }) => { prompts.push(prompt); return { text: "{}" }; } },
      });
    });
    // A Files open request lands while the new workbook is being created, and wins.
    const openNew = app.host.openNew.bind(app.host);
    app.host.openNew = async () => {
      await app.host.open("model.xlsx");
      void openNew;
      return { status: "superseded" } as const;
    };
    const box = await screen.findByRole("region", { name: "Ask a rabbit" });
    fireEvent.change(within(box).getByRole("textbox"), { target: { value: "Build a monthly budget" } });
    fireEvent.click(within(box).getByRole("button", { name: /Draft it/ }));
    await waitFor(() => expect(app.host.session?.getState().path).toBe("model.xlsx"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(prompts.some((prompt) => prompt.includes("Build a monthly budget"))).toBe(false);
  });
});

describe("Sheets keyboard shortcut sheet (X-4)", () => {
  // Fault: Sheets has no shortcut help.
  it("opens with ? on the home", async () => {
    await renderApp((bridge) => { withOfficeHome(bridge, true, [row("model.xlsx")]); });
    await screen.findByRole("navigation", { name: "Sheets home" });
    fireEvent.keyDown(document.body, { key: "?" });
    const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(sheet).getByText("Ask about this (cell)")).toBeTruthy();
  });
});
