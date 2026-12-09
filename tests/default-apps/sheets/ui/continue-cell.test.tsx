// @vitest-environment jsdom
/**
 * The Sheets Continue cell (spec 2788 HOME-3, O3b): leaving a workbook
 * records the active cell as `{ kind: "cell", sheet, ref, label }` with an
 * anchor-only touch, and Resume (or "Open the Assistant") opens the workbook
 * there. Renderer tests: the office home is faked at the bridge.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { OfficeHomeAnchor, OfficeHomeItem } from "../../../../home/apps/_shared/matrix-os";
import { ToastProvider } from "../../../../home/apps/_shared/office-ui";
import { clearOfficeHomeMemory } from "../../../../home/apps/_shared/office-ui/home/office-home-client";
import { SheetsApp } from "../../../../home/apps/sheets/src/ui/SheetsApp";
import { OfficeHomeTouchRequestSchema } from "../../../../packages/contracts/src/office-home";
import { FakeBridge, flush, gridOf, renderApp, workbookBytes } from "./harness";

afterEach(() => { cleanup(); clearOfficeHomeMemory(); });

let uuid = 0;
function row(path: string, anchor: OfficeHomeAnchor | null = null): OfficeHomeItem {
  uuid++;
  return {
    id: `00000000-0000-4000-8000-${String(uuid).padStart(12, "0")}`, app: "sheets", path, name: path.split("/").pop() as string,
    source: "matrix_home", sourceLabel: "Matrix home", lastOpenedAt: new Date().toISOString(), lastEditedAt: null, lastEditedBy: null,
    pinnedAt: null, anchor, revisionCount: null, trackChanges: null, state: "ok", revision: 1,
  };
}

type Touch = { path: string; intent?: string; anchor?: OfficeHomeAnchor };

/** Two sheets: "Inputs" (A1..A3) and "Assumptions" (B3 = 0.2). */
function twoSheets() {
  return workbookBytes((workbook, sheet) => {
    workbook.renameSheet(sheet, "Inputs");
    workbook.setRange(sheet, { row: 0, col: 0 }, [[1], [2], [3]]);
    const assumptions = workbook.addSheet("Assumptions").id;
    workbook.setCell(assumptions, { row: 2, col: 1 }, 0.2);
  });
}

async function setup(flag: boolean, rows: OfficeHomeItem[], files: Record<string, Uint8Array>) {
  const touches: Touch[] = [];
  const app = await renderApp((bridge: FakeBridge) => withHome(bridge, flag, rows, files, touches));
  return { app, touches };
}

function withHome(bridge: FakeBridge, flag: boolean, rows: OfficeHomeItem[], files: Record<string, Uint8Array>, touches: Touch[]): void {
  for (const [path, bytes] of Object.entries(files)) bridge.fileStore.put(path, bytes);
  Object.assign(bridge, {
    features: { office_v2: flag },
    capabilities: async () => ({ ai: true }),
    ai: { generate: async () => ({ text: "ok" }) },
    officeHome: {
      enabled: async () => ({ enabled: true }),
      list: async ({ view }: { view: string }) => ({ items: view === "pinned" ? [] : rows, nextCursor: null,
        counts: { pinned: 0, shared: null, org: null, trash: null }, asOf: new Date().toISOString() }),
      touch: async (request: Touch) => {
        OfficeHomeTouchRequestSchema.parse({ ...request, app: "sheets" });
        touches.push(request);
        return { item: row(request.path, request.anchor ?? null) };
      },
      pin: async () => { throw new Error("not used"); },
      remove: async () => ({ removed: true, revision: 2 }),
      import: async () => ({ imported: 0 }),
      thumbnail: async () => ({ thumbnail: { kind: "sheet", cols: 2, rows: 2, filled: "1111", headerRow: true } }),
    },
  });
}

function nameBox(): HTMLInputElement {
  return screen.getByLabelText(/^Name box/) as HTMLInputElement;
}

function activeSheetName(app: Awaited<ReturnType<typeof renderApp>>): string {
  const session = app.session();
  return session.sheet(session.getState().activeSheetId).name;
}

function moveTo(app: Awaited<ReturnType<typeof renderApp>>, right: number, down: number): void {
  const grid = gridOf(app.container);
  act(() => grid.focus());
  for (let i = 0; i < right; i++) fireEvent.keyDown(grid, { key: "ArrowRight" });
  for (let i = 0; i < down; i++) fireEvent.keyDown(grid, { key: "ArrowDown" });
}

const anchorTouches = (touches: Touch[]) => touches.filter((touch) => touch.intent === "anchor");

describe("Sheets Continue cell: Resume (HOME-3)", () => {
  // Fault: the Continue card does not name the cell, or Resume opens at A1 of the first sheet.
  it("names the anchor and Resume opens the workbook at that sheet and cell", async () => {
    const anchor = { kind: "cell", sheet: "Assumptions", ref: "B3", label: "Assumptions, B3" } as const;
    const { app } = await setup(true, [row("model.xlsx", anchor)], { "model.xlsx": await twoSheets() });
    expect(await screen.findByText(/Assumptions, B3/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    await screen.findByRole("grid");
    await waitFor(() => expect(nameBox().value).toBe("B3"));
    expect(activeSheetName(app)).toBe("Assumptions");
    expect(screen.queryByRole("complementary", { name: "Assistant" })).toBeNull();
  });

  // Fault: "Open the Assistant" opens the workbook without the panel, or leaves the focus on the grid.
  it("Open the Assistant opens at the cell with the Assistant panel focused", async () => {
    const anchor = { kind: "cell", sheet: "Assumptions", ref: "B3", label: "Assumptions, B3" } as const;
    await setup(true, [row("model.xlsx", anchor)], { "model.xlsx": await twoSheets() });
    fireEvent.click(await screen.findByRole("button", { name: "Open the Assistant" }));
    const panel = await screen.findByRole("complementary", { name: "Assistant" });
    await waitFor(() => expect(nameBox().value).toBe("B3"));
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true));
  });

  // Fault: a sheet that was removed or renamed, or a ref past the sheet's edge, makes Resume fail.
  it.each([
    ["a missing sheet", { kind: "cell", sheet: "Gone", ref: "B3", label: "Gone, B3" }],
    ["an out-of-range ref", { kind: "cell", sheet: "Assumptions", ref: "ZZZ9999999", label: "Assumptions, ZZZ9999999" }],
  ] as const)("opens at A1 of the first sheet for %s, without an error", async (_name, anchor) => {
    const { app } = await setup(true, [row("model.xlsx", anchor)], { "model.xlsx": await twoSheets() });
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await screen.findByRole("grid");
    await flush();
    expect(nameBox().value).toBe("A1");
    expect(activeSheetName(app)).toBe("Inputs");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Fault (mirrors Docs' useDocumentBound): a workbook that replaced the resumed one gets its cell and panel.
  it("never applies Resume to a workbook that replaced the one it opened", async () => {
    const anchor = { kind: "cell", sheet: "Assumptions", ref: "B3", label: "Assumptions, B3" } as const;
    const { app } = await setup(true, [row("model.xlsx", anchor)], { "model.xlsx": await twoSheets(), "other.xlsx": await twoSheets() });
    // A Files open request wins the race against Resume's open.
    const open = app.host.open.bind(app.host);
    app.host.open = async (path, options) => {
      if (path !== "model.xlsx") return open(path, options);
      await open("other.xlsx");
      return { status: "superseded" } as const;
    };
    fireEvent.click(await screen.findByRole("button", { name: "Open the Assistant" }));
    await waitFor(() => expect(app.host.session?.getState().path).toBe("other.xlsx"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await flush();
    expect(nameBox().value).toBe("A1");
    expect(screen.queryByRole("complementary", { name: "Assistant" })).toBeNull();
  });
});

describe("Sheets Continue cell: leaving records the cell (HOME-3)", () => {
  // Fault: going Home records nothing, records the wrong cell, or moves the file in Recent.
  it("records the active cell with an anchor-only touch when the owner goes Home", async () => {
    const { app, touches } = await setup(true, [row("model.xlsx")], { "model.xlsx": await twoSheets() });
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await screen.findByRole("grid");
    moveTo(app, 1, 2);
    await waitFor(() => expect(nameBox().value).toBe("B3"));
    const before = touches.length;
    fireEvent.click(screen.getByRole("button", { name: "Back to Sheets home" }));
    await waitFor(() => expect(anchorTouches(touches)).toHaveLength(1));
    expect(anchorTouches(touches)[0]).toEqual({ path: "model.xlsx", intent: "anchor", anchor: { kind: "cell", sheet: "Inputs", ref: "B3", label: "Inputs, B3" } });
    // Leaving never moves the file in Recent.
    expect(touches.slice(before).filter((touch) => touch.intent !== "anchor")).toEqual([]);
  });

  // Fault: opening another workbook or hiding the window loses where the owner was.
  it("records the cell when another workbook opens and when the window is hidden", async () => {
    const { app, touches } = await setup(true, [row("model.xlsx")], { "model.xlsx": await twoSheets(), "other.xlsx": await twoSheets() });
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    await screen.findByRole("grid");
    moveTo(app, 0, 1);
    await waitFor(() => expect(nameBox().value).toBe("A2"));
    act(() => app.bridge.requestOpen("other.xlsx"));
    await waitFor(() => expect(app.host.session?.getState().path).toBe("other.xlsx"));
    await waitFor(() => expect(anchorTouches(touches)).toContainEqual(expect.objectContaining({ path: "model.xlsx", anchor: expect.objectContaining({ ref: "A2" }) })));
    moveTo(app, 2, 0);
    await waitFor(() => expect(nameBox().value).toBe("C1"));
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    await waitFor(() => expect(anchorTouches(touches)).toContainEqual(expect.objectContaining({ path: "other.xlsx", anchor: expect.objectContaining({ ref: "C1", label: "Inputs, C1" }) })));
  });

  // Fault (Codex r10 P1 6): on a first open the open report was still in flight when the owner went Home,
  // so the anchor reached the gateway first (`not_found`) and the later open made a row with no cell.
  it("sends the anchor only after a slow first-open report settles", async () => {
    // The app's own session host, which mirrors opens to the office home (the harness host has no mirror).
    const bridge = new FakeBridge();
    const touches: Touch[] = [];
    withHome(bridge, true, [], { "model.xlsx": await twoSheets() }, touches);
    const officeHome = (bridge as unknown as { officeHome: { touch: (request: Touch) => Promise<unknown> } }).officeHome;
    const reply = officeHome.touch;
    let releaseOpen!: () => void;
    const held = new Promise<void>((resolve) => { releaseOpen = resolve; });
    officeHome.touch = async (request) => {
      if (request.intent === "open") await held;
      return reply(request);
    };
    bridge.pendingRequest = { path: "model.xlsx", requestedAt: new Date(0).toISOString(), nonce: "n1" };
    render(<ToastProvider><SheetsApp bridge={bridge} /></ToastProvider>);
    const grid = await screen.findByRole("grid");
    act(() => grid.focus());
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    await waitFor(() => expect(nameBox().value).toBe("B2"));
    fireEvent.click(screen.getByRole("button", { name: "Back to Sheets home" }));
    await flush();
    expect(touches).toEqual([]);
    releaseOpen();
    await waitFor(() => expect(anchorTouches(touches)).toHaveLength(1));
    expect(touches.map((touch) => touch.intent)).toEqual(["open", "anchor"]);
  });

  // Fault: with the Office Home off, leaving a workbook starts sending anchors.
  it("records nothing with the flag off", async () => {
    const bytes = await twoSheets();
    const { app, touches } = await setup(false, [], { "model.xlsx": bytes });
    act(() => app.bridge.requestOpen("model.xlsx"));
    await screen.findByRole("grid");
    moveTo(app, 1, 1);
    fireEvent.click(screen.getByRole("button", { name: "Back to Sheets home" }));
    await flush();
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    await flush();
    expect(anchorTouches(touches)).toEqual([]);
  });
});
