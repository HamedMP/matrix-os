import { describe, expect, it, vi } from "vitest";
import * as client from "../../packages/client/src/index.js";

const target = { computerId: "computer:laptop", ownerId: "user_folder_test", machineId: "machine_folder_test", runtimeSlot: "laptop" };
const location = { computerId: target.computerId, path: "repo" };

describe("bound Matrix folder browser client", () => {
  it("refuses a contradictory computer label before calling the bound transport", async () => {
    const selection = { ...location, computerId: "computer:primary" };
    const request = vi.fn().mockImplementation(() => Promise.resolve(Response.json({
      status: "ok", ...selection, entries: [], truncated: false,
    })));
    const browser = client.createGatewayFolderBrowser({
      target: { ...target, computerId: selection.computerId }, request, isCurrent: () => true,
    });
    const refusal = { status: "error", code: "target_changed" };
    expect(await browser.listFolders(selection)).toEqual(refusal);
    expect(await browser.mkdir({ ...selection, name: "folder", requestId: "req_fixture" })).toEqual(refusal);
    expect(await browser.openFolder(selection)).toEqual(refusal);
    expect(request).not.toHaveBeenCalled();
  });

  it("uses only the selected binding and drops a late listing after replacement", async () => {
    let active = true;
    let release!: () => void;
    const request = vi.fn(() => new Promise<Response>(resolve => {
      release = () => resolve(Response.json({ status: "ok", ...location, entries: [], truncated: false }));
    }));
    const browser = client.createGatewayFolderBrowser({ target, request, isCurrent: () => active });
    const read = browser.listFolders(location);
    expect(request).toHaveBeenCalledWith(
      "/api/files/list?view=folders&computerId=computer%3Alaptop&path=repo",
      expect.objectContaining({ method: "GET", expectedTarget: true }),
    );
    active = false;
    release();
    expect(await read).toEqual({ status: "error", code: "target_changed" });
    expect(await browser.listFolders({ ...location, computerId: "computer:primary" })).toEqual({ status: "error", code: "target_changed" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("returns a typed timeout for a noncooperative transport", async () => {
    const request = vi.fn(() => new Promise<Response>(() => undefined));
    const browser = client.createGatewayFolderBrowser({ target, request, isCurrent: () => true, timeoutMs: 15 });
    expect(await browser.listFolders(location)).toEqual({ status: "error", code: "timeout" });
  });

  it("creates only under an explicit parent and verifies the returned path", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ path: "repo/folder" }))
      .mockResolvedValueOnce(Response.json({ path: "projects/folder" }));
    const browser = client.createGatewayFolderBrowser({ target, request, isCurrent: () => true });
    const child = { ...location, name: "folder", requestId: "req_fixture" };
    expect(await browser.mkdir({ ...child, path: "" })).toEqual({ status: "error", code: "invalid_path" });
    expect(request).not.toHaveBeenCalled();
    expect(await browser.mkdir(child)).toEqual({ status: "ok", computerId: target.computerId, path: "repo/folder" });
    expect(request).toHaveBeenCalledWith("/api/projects/mkdir", expect.objectContaining({
      method: "POST", expectedTarget: true,
      body: { mode: "studio-folder-browser", folder: { name: "folder", parent: "repo", clientRequestId: "req_fixture" } },
    }));
    expect(await browser.mkdir(child)).toEqual({ status: "error", code: "target_changed" });
  });

  it("discards a late mkdir acknowledgement and maps a scoped conflict safely", async () => {
    let active = true;
    let release!: () => void;
    const request = vi.fn().mockResolvedValueOnce(Response.json({ error: {
      code: "folder_conflict", message: "private runtime diagnostic",
    } }, { status: 409 })).mockImplementationOnce(() => new Promise<Response>(resolve => {
      release = () => resolve(Response.json({ path: "repo/folder" }));
    }));
    const browser = client.createGatewayFolderBrowser({ target, request, isCurrent: () => active });
    const child = { ...location, name: "folder", requestId: "req_fixture" };
    expect(await browser.mkdir(child)).toEqual({ status: "error", code: "folder_conflict" });
    const create = browser.mkdir(child);
    active = false;
    release();
    expect(await create).toEqual({ status: "error", code: "target_changed" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("verifies registration through the same bound catalog and refuses a different directory", async () => {
    const accepted = { path: "repo", projectId: "proj_fixture", projectSlug: "sample" };
    const request = vi.fn().mockResolvedValueOnce(Response.json(accepted)).mockResolvedValueOnce(Response.json({ path: "repo" }))
      .mockResolvedValueOnce(Response.json(accepted)).mockResolvedValueOnce(Response.json({ path: "unrelated" }));
    const browser = client.createGatewayFolderBrowser({ target, request, isCurrent: () => true });
    expect(await browser.openFolder(location)).toEqual({ status: "ok", computerId: target.computerId, ...accepted });
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      "/api/projects/folder-open", "/api/projects/sample/files-location?projectId=proj_fixture",
    ]);
    expect(request.mock.calls.every(([, options]) => options.expectedTarget)).toBe(true);
    expect(await browser.openFolder(location)).toEqual({ status: "error", code: "target_changed" });
  });
});
