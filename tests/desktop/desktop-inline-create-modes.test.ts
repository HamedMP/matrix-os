// @vitest-environment jsdom
// Electron's inline create row (slice 1d): the Terminal mode starts a terminal in the place's folder on the window's
// Matrix computer and opens its tab. Faults detected: no Terminal mode on Electron; the terminal started outside the
// place's folder or on the wrong computer; a started terminal not opened; a failure shown as a server message or a
// generic "there" instead of the folder copy; a new folder that does not open its folder page.
import { afterEach, describe, expect, it, vi } from "vitest";

const createInFolder = vi.hoisted(() => vi.fn<(computerId: string, folder: string) => Promise<string | null>>());
const mkdirFolder = vi.hoisted(() => vi.fn());
const openFolderPage = vi.hoisted(() => vi.fn());
vi.mock("@desktop/renderer/src/lib/studio-terminal-host", async (importOriginal) => ({ ...(await importOriginal<object>()), createStudioTerminalInFolder: createInFolder, mkdirStudioFolder: mkdirFolder }));
vi.mock("@matrix-os/ui/studio", async (importOriginal) => ({ ...(await importOriginal<object>()), openFolderPage }));
vi.mock("@desktop/renderer/src/features/board/clone-folder", () => ({ createDesktopGitUrlMode: () => ({ id: "git-url", label: "From a Git URL", placeholder: () => "", busyLabel: "Cloning…", submit: vi.fn() }) }));
vi.mock("@desktop/renderer/src/features/studio/studio-actions", () => ({ activateStudioTab: vi.fn() }));

import { desktopInlineCreateModes } from "@desktop/renderer/src/features/studio/desktop-inline-create-modes";
import { useTabs } from "@desktop/renderer/src/stores/tabs";

const signal = new AbortController().signal;
const place = { computerId: "computer:primary", parentFolder: "code/kiki" };

afterEach(() => { createInFolder.mockReset(); });

describe("Electron inline create modes", () => {
  it("offers Folder, Terminal, then From a Git URL", () => {
    expect(desktopInlineCreateModes().map((mode) => mode.id)).toEqual(["folder", "terminal", "git-url"]);
  });

  it("Terminal starts in the place's folder on its computer and opens the new session's tab", async () => {
    createInFolder.mockResolvedValueOnce("tws_a:tt_1");
    const terminal = desktopInlineCreateModes().find((mode) => mode.id === "terminal")!;
    await expect(terminal.submit("", place, signal)).resolves.toEqual({ ok: true, folder: "code/kiki" });
    expect(createInFolder).toHaveBeenCalledWith("computer:primary", "code/kiki");
    expect(useTabs.getState().tabs.some((tab) => tab.kind === "terminal" && tab.sessionName === "tws_a:tt_1")).toBe(true);
  });

  it("a new folder opens its folder page on the row's computer", async () => {
    mkdirFolder.mockResolvedValueOnce({ ok: true, folder: "code/kiki/new-app" });
    const folder = desktopInlineCreateModes().find((mode) => mode.id === "folder")!;
    await expect(folder.submit("new-app", place, signal)).resolves.toEqual({ ok: true, folder: "code/kiki/new-app" });
    expect(openFolderPage).toHaveBeenCalledWith({ computerId: "computer:primary", path: "code/kiki/new-app" });
  });

  it("a terminal that could not start shows the folder copy", async () => {
    createInFolder.mockResolvedValueOnce(null);
    const terminal = desktopInlineCreateModes().find((mode) => mode.id === "terminal")!;
    await expect(terminal.submit("", place, signal)).resolves.toEqual({ ok: false, error: "Couldn't start a terminal in this folder. Try again." });
  });
});
