import { ChangeSet } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWebEditor } from "../../shell/src/components/editor/web-editor-store";

const gateway = "http://localhost:4000";
const path = "projects/Release #1.txt";
const url = gateway + "/api/files/blob?path=" + encodeURIComponent(path);
const editor = () => useWebEditor.getState();
const fetchFile = vi.fn<typeof fetch>();
const tab = () => editor().tabs.find(file => file.path === path);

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
    fetchFile.mockResolvedValueOnce(new Response("First\r\n"))
      .mockResolvedValueOnce(new Response("Another"))
      .mockResolvedValueOnce(new Response("First\r\n"));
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
    await vi.waitFor(() => expect(fetchFile).toHaveBeenLastCalledWith(url + "&force=true", expect.objectContaining({
      method: "PUT", body: "Edited\r\n",
    })));
    replaceDocument("Newer\n");
    await editor().saveFile(path);
    saved.resolve(Response.json({ ok: true }));
    await pending;

    expect(tab()?.document).toMatchObject({ baseline: "Edited\r\n", content: "Newer\n" });
    expect(fetchFile).toHaveBeenCalledTimes(4);
  });

  it("retains a draft after a conflict and a failed overwrite", async () => {
    fetchFile.mockResolvedValueOnce(new Response("First"))
      .mockResolvedValueOnce(new Response("External"))
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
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

  it("aborts an old save before it can continue to a write and refuses a stale Files action", async () => {
    const preflight = Promise.withResolvers<Response>();
    fetchFile.mockResolvedValueOnce(new Response("First")).mockReturnValueOnce(preflight.promise);
    await editor().openFile(path, "owner-session");
    replaceDocument("Private draft");
    const pending = editor().saveFile(path);
    editor().setScope("different-session", gateway);

    expect(fetchFile.mock.calls[1][1]?.signal?.aborted).toBe(true);
    preflight.resolve(new Response("First"));
    await pending;
    await editor().openFile(path, "owner-session");
    expect(fetchFile).toHaveBeenCalledTimes(2);
    expect(editor().tabs).toEqual([]);
  });

  it("rechecks the selected gateway immediately before the conditional save writes", async () => {
    const preflight = Promise.withResolvers<Response>();
    fetchFile.mockResolvedValueOnce(new Response("First")).mockReturnValueOnce(preflight.promise);
    await editor().openFile(path, "owner-session");
    replaceDocument("Previous computer draft");
    const pending = editor().saveFile(path);

    vi.stubEnv("GATEWAY_URL", "http://localhost:4001");
    preflight.resolve(new Response("First"));
    await pending;
    expect(fetchFile).toHaveBeenCalledTimes(2);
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
