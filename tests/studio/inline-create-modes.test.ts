// Slice 1d: the inline create row's Folder and Terminal modes (hosts supply the requests; the modes own validation,
// idempotency and app copy). Faults detected: a folder name the gateway refuses (spaces, capitals, slashes) reaching
// the request; the wrong parent or prefix (home lands in ~/projects); a retry minting a new request id (duplicate
// folder) or a changed name reusing the old one (request_conflict); a server error string leaking into the row; the
// terminal not starting in the place's folder.
import { describe, expect, it, vi } from "vitest";
import { createFolderInlineMode, createTerminalInlineMode, folderCreateErrorMessage } from "@matrix-os/ui/studio";

const signal = new AbortController().signal;

describe("Folder mode", () => {
  it("prefixes the place's folder (home: the gateway's default parent) and validates folder names", () => {
    const mode = createFolderInlineMode({ homeParent: "projects", mkdir: vi.fn() });
    expect(mode).toMatchObject({ id: "folder", label: "Folder", busyLabel: "Creating…" });
    expect(mode.prefix?.({ computerId: "c", parentFolder: "code" })).toBe("~/code/");
    expect(mode.prefix?.({ computerId: "c", parentFolder: "" })).toBe("~/projects/");
    const place = { computerId: "c", parentFolder: "code" };
    expect(mode.validate?.("pantry-ai", place)).toBeNull();
    for (const bad of ["", "Pantry AI", "a/b", "../x", "-x"]) expect(mode.validate?.(bad, place), bad).toMatch(/lowercase/);
  });

  it("creates in the place's folder with one request id per unchanged input, and maps refusals to app copy", async () => {
    const mkdir = vi.fn().mockResolvedValueOnce({ ok: false, code: "folder_conflict" }).mockResolvedValueOnce({ ok: true, folder: "code/pantry-ai" })
      .mockResolvedValueOnce({ ok: false, code: "pg: duplicate key /home/matrix" });
    const mode = createFolderInlineMode({ mkdir });
    const place = { computerId: "computer:main", parentFolder: "code" };
    await expect(mode.submit(" pantry-ai ", place, signal)).resolves.toEqual({ ok: false, error: "A folder with that name already exists there." });
    await expect(mode.submit("pantry-ai", place, signal)).resolves.toEqual({ ok: true, folder: "code/pantry-ai" });
    const [first, second] = mkdir.mock.calls.map(([input]) => input);
    expect(first).toMatchObject({ computerId: "computer:main", parentFolder: "code", name: "pantry-ai" });
    expect(first.requestId).toMatch(/^req_[A-Za-z0-9_-]+$/);
    expect(second.requestId).toBe(first.requestId);
    await expect(mode.submit("other", place, signal)).resolves.toEqual({ ok: false, error: "Couldn't create the folder. Try again." });
    expect(mkdir.mock.calls[2]![0].requestId).not.toBe(first.requestId);
    expect(mkdir.mock.calls[0]![1]).toBe(signal);
    expect(folderCreateErrorMessage("invalid_parent")).toBe("That folder isn't available. Pick a folder in your home.");
  });
});

describe("Folder mode › after create", () => {
  it("hands the new home-relative folder to onCreated (hosts open its folder page); a refusal opens nothing", async () => {
    const onCreated = vi.fn();
    const mkdir = vi.fn().mockResolvedValueOnce({ ok: true, folder: "code/pantry-ai" }).mockResolvedValueOnce({ ok: false, code: "folder_conflict" });
    const mode = createFolderInlineMode({ mkdir, onCreated });
    const place = { computerId: "computer:main", parentFolder: "code" };
    await mode.submit("pantry-ai", place, signal);
    expect(onCreated).toHaveBeenCalledWith({ computerId: "computer:main", folder: "code/pantry-ai" });
    await mode.submit("pantry-ai", place, signal);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });
});

describe("Terminal mode", () => {
  it("starts a terminal in the place's folder, the typed name optional", async () => {
    const open = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const mode = createTerminalInlineMode({ open });
    const place = { computerId: "computer:main", parentFolder: "code/kiki" };
    expect(mode.validate?.("", place)).toBeNull();
    await expect(mode.submit(" deploy ", place, signal)).resolves.toEqual({ ok: true, folder: "code/kiki" });
    expect(open).toHaveBeenCalledWith({ computerId: "computer:main", folder: "code/kiki", name: "deploy" }, signal);
    await expect(mode.submit("", place, signal)).resolves.toEqual({ ok: false, error: "Couldn't start a terminal there. Try again." });
  });
});
