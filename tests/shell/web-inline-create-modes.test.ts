// Outcome: after Web's inline row makes a folder, that folder's page opens on this computer (Hamed: a new folder is a
// place to work). Faults detected: no page opened; the page opened at the parent or the typed name instead of the
// canonical folder the route returned; a refused or other-computer create opening a page.
import { afterEach, describe, expect, it, vi } from "vitest";

const createFolder = vi.hoisted(() => vi.fn());
const openFolderPage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/studio-terminal-host", () => ({ createStudioFolder: createFolder }));
vi.mock("@/lib/web-clone-folder", () => ({ createWebGitUrlMode: () => ({ id: "git-url", label: "From a Git URL", placeholder: () => "", busyLabel: "Cloning…", submit: vi.fn() }) }));
vi.mock("../../shell/src/components/studio/use-web-studio-terminals", () => ({ openWebTerminalInFolder: vi.fn() }));
vi.mock("@matrix-os/ui/studio", async (importOriginal) => ({ ...(await importOriginal<object>()), openFolderPage }));

import { webInlineCreateModes } from "../../shell/src/components/studio/web-inline-create-modes";

const signal = new AbortController().signal;
afterEach(() => { createFolder.mockReset(); openFolderPage.mockReset(); });

describe("Web inline create › Folder", () => {
  it("opens the new folder's page with the route's canonical folder", async () => {
    createFolder.mockResolvedValueOnce({ ok: true, folder: "projects/pantry-ai" });
    const folder = webInlineCreateModes("computer:main", "Main").find((mode) => mode.id === "folder")!;
    await expect(folder.submit("pantry-ai", { computerId: "computer:main", parentFolder: "" }, signal)).resolves.toEqual({ ok: true, folder: "projects/pantry-ai" });
    expect(openFolderPage).toHaveBeenCalledWith({ computerId: "computer:main", path: "projects/pantry-ai" });
  });

  it("a refused or other-computer create opens nothing", async () => {
    createFolder.mockResolvedValueOnce({ ok: false, code: "folder_conflict" });
    const folder = webInlineCreateModes("computer:main", "Main").find((mode) => mode.id === "folder")!;
    await folder.submit("pantry-ai", { computerId: "computer:main", parentFolder: "code" }, signal);
    await folder.submit("pantry-ai", { computerId: "computer:qa", parentFolder: "code" }, signal);
    expect(openFolderPage).not.toHaveBeenCalled();
  });
});
