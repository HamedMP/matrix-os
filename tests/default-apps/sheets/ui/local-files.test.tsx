// @vitest-environment jsdom
/**
 * Opening a workbook from this computer (chooser and drag and drop): it is
 * checked, saved as a copy to Documents and opened from there. When the copy
 * cannot be written it opens as a local document that saves back as a
 * download. Also: downloading a copy of a Matrix workbook. Only the
 * browser's file input and downloads are used, so Web Desktop and Electron
 * Desktop behave the same.
 */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openXlsx } from "../../../../home/apps/_shared/office-engine/index";
import { bridgeError } from "../session/fakes";
import { flush, renderApp, renderWithWorkbook, workbookBytes } from "./harness";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Makes the next file chooser pick `file`. */
function chooseOnComputer(file: File): void {
  vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
    if (this.type !== "file") return;
    Object.defineProperty(this, "files", { configurable: true, value: [file] });
    this.dispatchEvent(new Event("change"));
  });
}

/** Opens a workbook from this computer; `failCopy` makes saving the Matrix copy fail, so it stays local. */
async function openLocal(name = "Budget.xlsx", failCopy: string | null = "forbidden") {
  const app = await renderApp();
  app.bridge.fileStore.failNext = failCopy;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  chooseOnComputer(new File([(await workbookBytes()) as BlobPart], name));
  fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
  await flush();
  await flush();
  return app;
}

function edit(app: Awaited<ReturnType<typeof renderApp>>, text: string): void {
  act(() => {
    app.session().setCellInput(app.session().getState().activeSheetId, { row: 0, col: 0 }, text);
  });
}

async function a1(bytes: Uint8Array): Promise<unknown> {
  const workbook = await openXlsx(bytes);
  return workbook.getCell(workbook.listSheets()[0]!.id, { row: 0, col: 0 }).value;
}

function openBackstageItem(name: string): void {
  fireEvent.click(screen.getByRole("tab", { name: "File" }));
  fireEvent.click(within(screen.getByRole("dialog", { name: /File/ })).getByRole("button", { name }));
}

describe("a workbook from this computer saved to Matrix", () => {
  function toastTitles(): string[] {
    return [...document.querySelectorAll(".oui-toast__title")].map((node) => node.textContent ?? "");
  }

  it("saves the chosen file unchanged to Documents and opens it there, with a recent entry", async () => {
    const original = await workbookBytes();
    const app = await renderApp();
    chooseOnComputer(new File([original as BlobPart], "Budget.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
    await flush();
    await flush();
    expect(app.bridge.fileStore.writes).toEqual([{ path: "Documents/Budget.xlsx", ifVersion: null, size: original.length }]);
    expect(app.bridge.fileStore.bytes("Documents/Budget.xlsx")).toEqual(original);
    expect(app.session().getState()).toMatchObject({ source: "matrix", path: "Documents/Budget.xlsx", autosave: true });
    expect(screen.queryByText("From this computer")).toBeNull();
    expect(toastTitles()).toContain("Saved a copy to Documents/Budget.xlsx");

    fireEvent.click(screen.getByRole("button", { name: "Back to Sheets home" }));
    await flush();
    expect(screen.getByRole("button", { name: /^Budget\.xlsx, in / })).toBeTruthy();
  });

  it("never overwrites a file of the same name: the copy gets the next number", async () => {
    const app = await renderApp((bridge) => {
      bridge.fileStore.put("Documents/Budget.xlsx", new Uint8Array([1]));
    });
    chooseOnComputer(new File([(await workbookBytes()) as BlobPart], "Budget.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
    await flush();
    await flush();
    expect(app.bridge.fileStore.bytes("Documents/Budget.xlsx")).toEqual(new Uint8Array([1]));
    expect(app.session().getState().path).toBe("Documents/Budget (2).xlsx");
    expect(toastTitles()).toContain("Saved a copy to Documents/Budget (2).xlsx");
  });

  it("saves a dropped CSV to Documents and opens it from there", async () => {
    const app = await renderApp();
    const target = screen.getByRole("button", { name: /^Blank workbook/ });
    fireEvent.dragEnter(target, { dataTransfer: { types: ["Files"], files: [], dropEffect: "none" } });
    fireEvent.drop(target, { dataTransfer: { types: ["Files"], files: [new File(["name,amount\nTea,3\n"], "costs.csv")], dropEffect: "none" } });
    await flush();
    await flush();
    expect(app.bridge.fileStore.text("Documents/costs.csv")).toBe("name,amount\nTea,3\n");
    expect(app.session().getState()).toMatchObject({ source: "matrix", path: "Documents/costs.csv", format: "csv" });
  });

  it("writes nothing for a CSV that is not UTF-8, and says why it does not open", async () => {
    const app = await renderApp();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    chooseOnComputer(new File([new Uint8Array([0x61, 0x2c, 0xff, 0xfe, 0x0a])], "latin.csv"));
    fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
    await flush();
    await flush();
    expect(app.bridge.fileStore.writes).toEqual([]);
    expect(app.host.session).toBeNull();
    expect(document.querySelector(".oui-toast--danger .oui-toast__title")?.textContent).toBe("latin.csv could not be opened");
  });

  it("does not replace a workbook opened while the copy was uploading", async () => {
    const app = await renderApp(async (bridge) => {
      bridge.fileStore.put("Reports/Other.xlsx", await workbookBytes());
    });
    let release: () => void = () => undefined;
    app.bridge.fileStore.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    chooseOnComputer(new File([(await workbookBytes()) as BlobPart], "Budget.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
    await flush();
    act(() => app.bridge.requestOpen("Reports/Other.xlsx"));
    await flush();
    release();
    await flush();
    await flush();
    expect(app.bridge.fileStore.store.has("Documents/Budget.xlsx")).toBe(true);
    expect(app.session().getState().path).toBe("Reports/Other.xlsx");
  });

  it("opens the checked file from this computer when the saved copy cannot be read", async () => {
    const app = await renderApp();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(app.bridge.fileStore, "read").mockRejectedValueOnce(bridgeError("unavailable"));
    chooseOnComputer(new File([(await workbookBytes()) as BlobPart], "Budget.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
    await flush();
    await flush();
    await flush();
    expect(app.session().getState()).toMatchObject({ source: "local", path: null, name: "Budget.xlsx" });
    expect(toastTitles()).toContain("The copy could not be opened");
    expect(app.bridge.fileStore.store.has("Documents/Budget.xlsx")).toBe(true);
  });

  it("keeps the current workbook when the owner cancels the unsaved-edits question", async () => {
    const app = await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /^Blank workbook/ }));
    await flush();
    act(() => {
      app.session().setCellInput(app.session().getState().activeSheetId, { row: 0, col: 0 }, "7");
    });
    const blank = app.session();
    chooseOnComputer(new File([(await workbookBytes()) as BlobPart], "Budget.xlsx"));
    openBackstageItem("Open from this computer");
    await flush();
    await flush();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await flush();
    expect(app.session()).toBe(blank);
    expect(app.session().getState()).toMatchObject({ source: "matrix", path: null });
  });

  it("opens the file from this computer with a notice when the copy cannot be saved", async () => {
    const app = await openLocal("Budget.xlsx", "too_large");
    expect(app.session().getState()).toMatchObject({ source: "local", path: null });
    expect(screen.getByText("From this computer")).toBeTruthy();
    expect(toastTitles()).toContain("The copy could not be saved to Matrix");
    expect(document.body.textContent).not.toContain("too_large");
  });
});

describe("a workbook from this computer", () => {
  it("opens from the start screen as a local document with a badge and no recent entry", async () => {
    const app = await openLocal();
    expect(screen.getByRole("heading", { name: "Budget.xlsx" })).toBeTruthy();
    expect(screen.getByText("From this computer")).toBeTruthy();
    expect(app.session().getState()).toMatchObject({ source: "local", path: null, autosave: false });
    expect(app.bridge.db.rows).toEqual([]);
  });

  it("saves by downloading the updated file under the same name", async () => {
    const app = await openLocal();
    edit(app, "40");
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await flush();
    expect(app.downloads.map((file) => [file.name, file.mimeType])).toEqual([["Budget.xlsx", XLSX_MIME]]);
    expect(await a1(app.downloads[0]!.bytes)).toBe(40);
    expect(app.session().getState().dirty).toBe(false);
    expect(screen.getByText("Downloaded")).toBeTruthy();
    // Only the refused copy was tried; saving downloads and writes nothing to Matrix.
    expect(app.bridge.fileStore.writes.map((write) => write.path)).toEqual(["Documents/Budget.xlsx"]);
    expect(app.bridge.fileStore.store.size).toBe(0);
  });

  it("becomes a Matrix document after Save a copy to Matrix, and then appears in the recent list", async () => {
    const app = await openLocal();
    edit(app, "41");
    openBackstageItem("Save a copy to Matrix");
    await flush();
    const dialog = screen.getByRole("dialog", { name: "Save a copy to Matrix" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(await a1(app.bridge.fileStore.bytes("Documents/Budget.xlsx"))).toBe(41);
    expect(app.session().getState()).toMatchObject({ source: "matrix", path: "Documents/Budget.xlsx", autosave: true });
    expect(screen.queryByText("From this computer")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to Sheets home" }));
    await flush();
    expect(screen.getByRole("button", { name: /^Budget\.xlsx, in / })).toBeTruthy();
  });

  it("asks before leaving unsaved edits, and Save downloads them and goes home without a recent entry", async () => {
    const app = await openLocal();
    edit(app, "9");
    fireEvent.click(screen.getByRole("button", { name: "Back to Sheets home" }));
    await flush();
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("came from this computer");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await flush();
    expect(app.downloads).toHaveLength(1);
    expect(await a1(app.downloads[0]!.bytes)).toBe(9);
    expect(app.host.session).toBeNull();
    expect(screen.getByText("No recent workbooks")).toBeTruthy();
  });

  it("opens a spreadsheet dropped on the window and refuses other files", async () => {
    const app = await renderApp();
    app.bridge.fileStore.failNext = "forbidden";
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const target = screen.getByRole("button", { name: /^Blank workbook/ });
    const transfer = (files: File[]) => ({ types: ["Files"], files, dropEffect: "none" });
    fireEvent.dragEnter(target, { dataTransfer: transfer([]) });
    fireEvent.drop(target, { dataTransfer: transfer([new File(["x"], "photo.png")]) });
    await flush();
    expect(document.querySelector(".oui-toast--danger .oui-toast__title")?.textContent).toContain("photo.png");

    fireEvent.dragEnter(target, { dataTransfer: transfer([]) });
    fireEvent.drop(target, { dataTransfer: transfer([new File(["name,amount\nTea,3\n"], "costs.csv")]) });
    await flush();
    await flush();
    expect(screen.getByRole("heading", { name: "costs.csv" })).toBeTruthy();
    expect(app.session().getState()).toMatchObject({ source: "local", format: "csv" });
  });

  it("says why a file that is not a spreadsheet does not open, and writes nothing", async () => {
    const app = await renderApp();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    chooseOnComputer(new File(["not a zip"], "broken.xlsx"));
    fireEvent.click(screen.getByRole("button", { name: "Choose a file…" }));
    await flush();
    await flush();
    expect(document.querySelector(".oui-toast--danger .oui-toast__title")?.textContent).toBe("broken.xlsx could not be opened");
    expect(screen.getByRole("button", { name: /^Blank workbook/ })).toBeTruthy();
    expect(app.bridge.fileStore.writes).toEqual([]);
  });
});

describe("a Matrix workbook", () => {
  it("downloads a copy as .xlsx and as CSV without changing the file", async () => {
    const app = await renderWithWorkbook("Reports/Budget.xlsx");
    openBackstageItem("Download a copy (.xlsx)");
    await flush();
    openBackstageItem("Download as CSV");
    await flush();
    expect(app.downloads.map((file) => [file.name, file.mimeType])).toEqual([
      ["Budget.xlsx", XLSX_MIME],
      ["Budget.csv", "text/csv"],
    ]);
    expect(await a1(app.downloads[0]!.bytes)).toBe(1);
    expect(new TextDecoder().decode(app.downloads[1]!.bytes)).toContain("1,6,apple");
    expect(app.bridge.fileStore.writes).toEqual([]);
  });

  it("opens from this computer from the File tab, through a copy in Documents", async () => {
    const app = await renderWithWorkbook("Reports/Budget.xlsx");
    chooseOnComputer(new File([(await workbookBytes()) as BlobPart], "Other.xlsx"));
    openBackstageItem("Open from this computer");
    await flush();
    await flush();
    expect(screen.getByRole("heading", { name: "Other.xlsx" })).toBeTruthy();
    expect(app.session().getState()).toMatchObject({ source: "matrix", path: "Documents/Other.xlsx" });
  });
});
