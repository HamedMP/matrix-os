import { ChangeSet } from "@codemirror/state";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFileBlobRoutes } from "../../packages/gateway/src/file-blob-routes";
import { useWebEditor } from "../../shell/src/components/editor/web-editor-store";

const gateway = "http://localhost:4000";
const path = "projects/Release #1.txt";
const url = gateway + "/api/files/blob?path=" + encodeURIComponent(path);
const editor = () => useWebEditor.getState();
const fetchFile = vi.fn<typeof fetch>();
const tab = () => editor().tabs.find(file => file.path === path);
const originalRevision = '"' + "a".repeat(64) + '"';
const savedRevision = '"' + "b".repeat(64) + '"';

function loaded(body: string) {
  return new Response(body, { headers: { ETag: originalRevision } });
}

function savedResponse() {
  return Response.json({ ok: true }, { headers: { ETag: savedRevision } });
}

function replaceDocument(content: string) {
  const previous = tab()?.document?.content;
  if (previous === undefined) throw new Error("The document did not load");
  const changes = ChangeSet.of({ from: 0, to: previous.length, insert: content }, previous.length);
  editor().changeFile(path, content, changes);
}

beforeEach(() => {
  vi.stubEnv("GATEWAY_URL", gateway);
  vi.stubGlobal("fetch", fetchFile);
  editor().setScope("owner-session", gateway);
});

afterEach(() => {
  editor().setScope(null, gateway);
  fetchFile.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Web Editor file workspace", () => {
  it("reuses tabs and saves the selected file without dropping edits made during the save", async () => {
    fetchFile.mockResolvedValueOnce(loaded("First\r\n"))
      .mockResolvedValueOnce(loaded("Another"));
    await editor().openFile(path, "owner-session");
    await editor().openFile("another.md", "owner-session");
    await editor().openFile(path, "owner-session");
    expect(editor().activePath).toBe(path);
    expect(editor().tabs).toHaveLength(2);
    expect(tab()?.document?.content).toBe("First\n");

    const saved = Promise.withResolvers<Response>();
    fetchFile.mockReturnValueOnce(saved.promise);
    replaceDocument("Edited\n");
    const pending = editor().saveFile(path);
    await vi.waitFor(() => expect(fetchFile).toHaveBeenLastCalledWith(url, expect.objectContaining({
      method: "PUT", body: "Edited\r\n", headers: new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "If-Match": originalRevision,
      }),
    })));
    replaceDocument("Newer\n");
    await editor().saveFile(path);
    saved.resolve(savedResponse());
    await pending;

    expect(tab()?.document).toMatchObject({ baseline: "Edited\r\n", revision: savedRevision, content: "Newer\n" });
    expect(fetchFile).toHaveBeenCalledTimes(3);
  });

  it("retains a draft after a conflict and a failed overwrite", async () => {
    fetchFile.mockResolvedValueOnce(loaded("First"))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(savedResponse());
    await editor().openFile(path, "owner-session");
    replaceDocument("Draft");
    await editor().saveFile(path);

    expect(tab()).toMatchObject({ status: "conflict", document: { content: "Draft" } });
    expect(fetchFile).toHaveBeenCalledTimes(2);
    await editor().saveFile(path, { overwrite: true });
    expect(tab()).toMatchObject({ status: "conflict", document: { content: "Draft" } });
    await editor().saveFile(path, { overwrite: true });
    expect(tab()).toMatchObject({ status: "saved", document: { baseline: "Draft", content: "Draft" } });
  });

  it("keeps a second writer's save and the draft when the file changes before the Editor PUT", async () => {
    const home = await mkdtemp(join(tmpdir(), "matrix-editor-save-"));
    try {
      const api = new Hono().route("/api/files", createFileBlobRoutes({ homePath: home }));
      expect((await api.request(url, { method: "PUT", body: "First" })).status).toBe(200);
      let intervened = false;
      fetchFile.mockImplementation(async (input, init) => {
        if (init?.method === "PUT" && !intervened) {
          intervened = true;
          // An independent writer commits after all Editor reads and before its write reaches the gateway.
          const otherSave = await api.request(url + "&force=true", { method: "PUT", body: "Other" });
          expect(otherSave.status).toBe(200);
        }
        return api.request(new Request(input, init));
      });

      await editor().openFile(path, "owner-session");
      replaceDocument("Draft");
      await editor().saveFile(path);

      expect(tab()).toMatchObject({ status: "conflict", document: { content: "Draft" } });
      await expect(readFile(join(home, path), "utf8")).resolves.toBe("Other");
      await editor().saveFile(path, { overwrite: true });
      expect(tab()?.status).toBe("saved");
      await expect(readFile(join(home, path), "utf8")).resolves.toBe("Draft");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("aborts an in-flight save and refuses a stale Files action after the session changes", async () => {
    const write = Promise.withResolvers<Response>();
    fetchFile.mockResolvedValueOnce(loaded("First")).mockReturnValueOnce(write.promise);
    await editor().openFile(path, "owner-session");
    replaceDocument("Private draft");
    const pending = editor().saveFile(path);
    editor().setScope("different-session", gateway);

    expect(fetchFile.mock.calls[1][1]?.signal?.aborted).toBe(true);
    write.resolve(savedResponse());
    await pending;
    await editor().openFile(path, "owner-session");
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect(editor().tabs).toEqual([]);
  });

  it("does not send a conditional write after the selected gateway changes", async () => {
    fetchFile.mockResolvedValueOnce(loaded("First"));
    await editor().openFile(path, "owner-session");
    replaceDocument("Previous computer draft");

    vi.stubEnv("GATEWAY_URL", "http://localhost:4001");
    await editor().saveFile(path);
    expect(fetchFile).toHaveBeenCalledTimes(1);
  });

  it("refuses ambiguous paths and binary data before offering an editable document", async () => {
    await editor().openFile("../outside.txt", "owner-session");
    await editor().openFile(" report.txt", "owner-session");
    expect(fetchFile).not.toHaveBeenCalled();

    fetchFile.mockResolvedValueOnce(new Response(new Uint8Array([0x41, 0, 0x42])));
    await editor().openFile(path, "owner-session");
    expect(tab()).toMatchObject({ status: "error", error: "Editor can only open UTF-8 text files." });
    expect(tab()?.document).toBeUndefined();
  });
});
