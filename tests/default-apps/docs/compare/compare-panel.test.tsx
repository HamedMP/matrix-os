// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComparePanel } from "../../../../home/apps/docs/src/ui/compare/ComparePanel";
import type { DocumentEditorController } from "../../../../home/apps/docs/src/editor/index";
import { createDocx } from "../../../../home/apps/_shared/office-engine/index";
import { contractSession, fixture } from "../agent/helpers";

afterEach(cleanup);

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await settle();
  expect(check()).toBe(true);
}

function fakeEditor() {
  const editor = { setViewMode: vi.fn(), scrollTo: vi.fn() };
  return editor;
}

describe("<ComparePanel>", () => {
  it("compares with a document picked from Files, switches to markup and answers the substantive question", async () => {
    const { session, files } = await contractSession({ "Documents/contract-v2.docx": fixture("contract-v2.docx") });
    const editor = fakeEditor();
    const pickDocument = vi.fn(async () => "Documents/contract-v2.docx");
    render(<ComparePanel session={session} editor={editor as unknown as DocumentEditorController} pickDocument={pickDocument} files={files} onClose={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose from Files…" }));
    await until(() => screen.queryByRole("article") !== null);

    expect(pickDocument).toHaveBeenCalledWith({ title: "Compare with another version" });
    expect(editor.setViewMode).toHaveBeenCalledWith("markup");
    const card = screen.getByRole("article", { name: "Did anything substantive change?" });
    expect(within(card).getByText("Yes")).toBeTruthy();
    expect(within(card).getByText("Insertions")).toBeTruthy();
    expect(within(card).getByText("Substantive")).toBeTruthy();
    expect(session.getState()).toMatchObject({ path: null, dirty: true, name: "contract compared with contract-v2.docx" });

    const changes = within(card).getByRole("list", { name: "Changes" });
    fireEvent.click(within(changes).getAllByRole("button")[0]!);
    expect(editor.scrollTo).toHaveBeenCalledTimes(1);
  });

  it("hides a finished comparison once its document is no longer the one open", async () => {
    const { session } = await contractSession();
    const editor = fakeEditor();
    render(<ComparePanel session={session} editor={editor as unknown as DocumentEditorController} />);
    const file = new File([fixture("contract-v2.docx")], "contract-v2.docx");
    fireEvent.change(screen.getByLabelText("Word document to compare with"), { target: { files: [file] } });
    await until(() => screen.queryByRole("article") !== null);

    // Another document opens in the same workspace: the answer and its jump links belong to the comparison.
    await act(async () => {
      // The comparison is unsaved, so the owner leaves it without saving.
      expect(await session.adopt(createDocx({ paragraphs: ["Unrelated"] }), { name: "Other", dirty: false, discardChanges: true })).toMatchObject({ status: "opened" });
    });
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByRole("button", { name: "From this device…" })).toBeTruthy();

    // With no document open, the empty state shows instead of the old answer.
    await act(async () => {
      await session.close({ discardChanges: true });
    });
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByText("Nothing to compare yet")).toBeTruthy();
  });

  it("does nothing when the picker is cancelled", async () => {
    const { session, files } = await contractSession();
    const doc = session.requireDocument();
    render(<ComparePanel session={session} editor={null} pickDocument={async () => null} files={files} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose from Files…" }));
    await settle();
    expect(screen.queryByRole("article")).toBeNull();
    expect(session.requireDocument()).toBe(doc);
  });

  it("compares with a file from this device", async () => {
    const { session } = await contractSession();
    render(<ComparePanel session={session} editor={null} />);
    const file = new File([fixture("contract-v2.docx")], "contract-v2.docx");
    fireEvent.change(screen.getByLabelText("Word document to compare with"), { target: { files: [file] } });
    await until(() => screen.queryByRole("article") !== null);
    expect(session.getState().revisionCount).toBeGreaterThan(0);
  });

  it("refuses a device file over the size limit, chosen or dropped, without reading it", async () => {
    const { session } = await contractSession();
    render(<ComparePanel session={session} editor={null} />);
    const huge = (): File => {
      const file = new File(["small"], "huge.docx");
      Object.defineProperty(file, "size", { value: 10 * 1024 * 1024 + 1 });
      Object.defineProperty(file, "arrayBuffer", { value: vi.fn(() => Promise.reject(new Error("read"))) });
      return file;
    };
    const chosen = huge();
    fireEvent.change(screen.getByLabelText("Word document to compare with"), { target: { files: [chosen] } });
    await until(() => (screen.queryByRole("alert")?.textContent ?? "").includes("That file is too large to compare."));
    expect(chosen.arrayBuffer).not.toHaveBeenCalled();
    const dropped = huge();
    const panel = screen.getByRole("region", { name: "Choose the other version" }).parentElement!;
    fireEvent.drop(panel, { dataTransfer: { types: ["Files"], files: [dropped] } });
    await settle();
    expect(dropped.arrayBuffer).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("That file is too large to compare.");
    expect(session.getState().revisionCount).toBe(0);
  });

  it("drops a comparison when the document is edited while the device file is read", async () => {
    const { session } = await contractSession();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ComparePanel session={session} editor={null} />);
    const original = session.requireDocument();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const file = new File([fixture("contract-v2.docx")], "contract-v2.docx");
    const bytes = await file.arrayBuffer();
    Object.defineProperty(file, "arrayBuffer", { value: async () => (await gate, bytes) });
    fireEvent.change(screen.getByLabelText("Word document to compare with"), { target: { files: [file] } });
    act(() => {
      session.apply([{ type: "insertText", at: { blockId: original.getView().body.blocks[0]!.id, offset: 0 }, text: "Late " }]);
    });
    release();
    await until(() => screen.queryByRole("alert") !== null);
    expect(screen.getByRole("alert").textContent).toContain("The document changed while comparing. Compare again.");
    expect(session.requireDocument()).toBe(original);
    warn.mockRestore();
  });

  it("explains a file that cannot be compared", async () => {
    const { session } = await contractSession();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<ComparePanel session={session} editor={null} />);
    fireEvent.change(screen.getByLabelText("Word document to compare with"), { target: { files: [new File(["hello"], "notes.docx")] } });
    await until(() => screen.queryByRole("alert") !== null);
    expect(screen.getByRole("alert").textContent).toContain("That file is not a Word document this app can read.");
    fireEvent.change(screen.getByLabelText("Word document to compare with"), { target: { files: [new File(["hello"], "notes.txt")] } });
    await until(() => (screen.getByRole("alert").textContent ?? "").includes("Choose a Word document"));
    // The note was about the document open then; another one opening clears it.
    await act(async () => {
      await session.adopt(createDocx({ paragraphs: ["Unrelated"] }), { name: "Other", dirty: false, discardChanges: true });
    });
    expect(screen.queryByRole("alert")).toBeNull();
    warn.mockRestore();
  });
});

describe("Compare with siblings (spec 2788 OFF-2)", () => {
  // Fault: the stem rule offers unrelated files, or misses a renamed version.
  it("matches files that share the document's stem", async () => {
    const { documentStem, siblingCandidates } = await import("../../../../home/apps/docs/src/ui/compare/version-sources");
    expect(["contract-v2.docx", "Contract (3).docx", "contract_final.docx", "contract copy.docx"].map(documentStem)).toEqual(["contract", "contract", "contract", "contract"]);
    // Fault (Codex P2): a name that merely ends in a version word ("Renew", "Bold") is not a version of a shorter one.
    expect(["Renew.docx", "Re.docx", "Unsigned.docx", "Scaffold.docx"].map(documentStem)).toEqual(["renew", "re", "unsigned", "scaffold"]);
    const entry = (name: string, modifiedAt: string) => ({ name, path: `Documents/${name}`, kind: "file" as const, size: 1, modifiedAt });
    const found = siblingCandidates("Documents/contract.docx", [
      entry("contract.docx", "2026-12-01T00:00:00Z"), entry("contract-v2.docx", "2026-12-03T00:00:00Z"),
      entry("contract-v1.docx", "2026-12-02T00:00:00Z"), entry("pricing.docx", "2026-12-04T00:00:00Z"), entry("contract-v2.xlsx", "2026-12-05T00:00:00Z"),
    ]);
    expect(found.map((item) => item.name)).toEqual(["contract-v2.docx", "contract-v1.docx"]);
  });

  // Fault: a sibling comparison writes to a source file or saves the result without a click.
  it("compares with a listed sibling into a new unsaved document and leaves both files unchanged", async () => {
    const { session, files } = await contractSession({ "Documents/contract-v2.docx": fixture("contract-v2.docx") });
    const before = { a: files.bytes("Documents/contract.docx"), b: files.bytes("Documents/contract-v2.docx") };
    const list = async (dir: string) => ({
      truncated: false,
      entries: [{ name: "contract.docx", path: `${dir}/contract.docx` }, { name: "contract-v2.docx", path: `${dir}/contract-v2.docx` }]
        .map((entry) => ({ ...entry, kind: "file" as const, size: 1, modifiedAt: "2026-12-01T00:00:00Z" })),
    });
    const view = render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, list }} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /contract-v2\.docx/ }) !== null);
    // Fault: turning the flag off leaves the loaded suggestions usable.
    view.rerender(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, list }} suggestVersions={false} onClose={() => undefined} />);
    expect(screen.queryByRole("button", { name: /contract-v2\.docx/ })).toBeNull();
    view.rerender(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, list }} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /contract-v2\.docx/ }) !== null);
    fireEvent.click(screen.getByRole("button", { name: /contract-v2\.docx/ }));
    await until(() => screen.queryByRole("article") !== null);
    // Spec 2788 OFF-2 (Codex r8 P1 9): the redline is a preview until Apply; the original stays open.
    expect(session.getState()).toMatchObject({ path: "Documents/contract.docx", dirty: false });
    fireEvent.click(screen.getByRole("button", { name: "Apply as tracked changes" }));
    await until(() => session.getState().path === null);
    expect(session.getState()).toMatchObject({ path: null, dirty: true });
    expect(session.document?.listRevisions().some((revision) => revision.author === "Matrix Compare")).toBe(true);
    expect(files.writes).toHaveLength(0);
    expect(files.bytes("Documents/contract.docx")).toEqual(before.a);
    expect(files.bytes("Documents/contract-v2.docx")).toEqual(before.b);
  });

  // Fault (Codex r8 P1 9): choosing a version with unsaved edits wrote the original before the
  // redline opened, without a click.
  it("previews a comparison of an edited document and saves the original only on an explicit click", async () => {
    const { session, files } = await contractSession({ "Documents/contract-v2.docx": fixture("contract-v2.docx") });
    const list = async (dir: string) => ({
      truncated: false,
      entries: [{ name: "contract-v2.docx", path: `${dir}/contract-v2.docx`, kind: "file" as const, size: 1, modifiedAt: "2026-12-01T00:00:00Z" }],
    });
    const paragraph = session.requireDocument().getView().body.blocks.find((block) => block.type === "paragraph")!;
    session.apply([{ type: "insertText", at: { blockId: paragraph.id, offset: 0 }, text: "Edited " }]);
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, list }} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /contract-v2\.docx/ }) !== null);
    fireEvent.click(screen.getByRole("button", { name: /contract-v2\.docx/ }));
    await until(() => screen.queryByRole("article") !== null);
    expect(files.writes).toHaveLength(0);
    expect(session.getState()).toMatchObject({ path: "Documents/contract.docx", dirty: true });
    expect(screen.queryByRole("button", { name: "Apply as tracked changes" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save changes and apply" }));
    await until(() => session.getState().path === null);
    expect(files.writes.map((write) => write.path)).toEqual(["Documents/contract.docx"]);
    expect(session.document?.listRevisions().some((revision) => revision.author === "Matrix Compare")).toBe(true);
  });

  // Fault (Codex r10 P1 5): an edited document from this computer has no file to save to, so
  // "Save changes and apply" was refused after the preview succeeded. The panel now offers Save as
  // first (never a silent block); once saved, Apply opens the comparison and writes nothing more.
  it("offers Save as first for an edited document with no file, then applies without another write", async () => {
    const { session, files } = await contractSession();
    await session.openLocal({ name: "draft.docx", bytes: fixture("contract.docx") });
    const paragraph = session.requireDocument().getView().body.blocks.find((block) => block.type === "paragraph")!;
    session.apply([{ type: "insertText", at: { blockId: paragraph.id, offset: 0 }, text: "Edited " }]);
    const saveAs = vi.fn();
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={files} suggestVersions onClose={() => undefined} saveAs={saveAs} />);
    fireEvent.change(screen.getByLabelText("Word document to compare with"), { target: { files: [new File([fixture("contract-v2.docx")], "contract-v2.docx")] } });
    await until(() => screen.queryByRole("article") !== null);
    expect(screen.queryByRole("button", { name: "Save changes and apply" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save as…" }));
    expect(saveAs).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/has no file in your home yet/)).toBeTruthy();
    // The owner saves it to the home (the app's Save as dialog).
    await act(async () => { await session.saveAs("Documents/draft.docx"); });
    const writes = files.writes.length;
    fireEvent.click(await screen.findByRole("button", { name: "Apply as tracked changes" }));
    await until(() => session.getState().path === null);
    expect(session.document?.listRevisions().some((revision) => revision.author === "Matrix Compare")).toBe(true);
    expect(files.writes).toHaveLength(writes);
  });

  // Fault: a preview that the owner left (edited the document) still opened when applied.
  it("drops a preview once the open document is edited", async () => {
    const { session, files } = await contractSession({ "Documents/contract-v2.docx": fixture("contract-v2.docx") });
    const list = async (dir: string) => ({
      truncated: false,
      entries: [{ name: "contract-v2.docx", path: `${dir}/contract-v2.docx`, kind: "file" as const, size: 1, modifiedAt: "2026-12-01T00:00:00Z" }],
    });
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, list }} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /contract-v2\.docx/ }) !== null);
    fireEvent.click(screen.getByRole("button", { name: /contract-v2\.docx/ }));
    await until(() => screen.queryByRole("button", { name: "Apply as tracked changes" }) !== null);
    const paragraph = session.requireDocument().getView().body.blocks.find((block) => block.type === "paragraph")!;
    act(() => { session.apply([{ type: "insertText", at: { blockId: paragraph.id, offset: 0 }, text: "Later " }]); });
    await settle();
    expect(screen.queryByRole("button", { name: /apply/i })).toBeNull();
    expect(session.getState().path).toBe("Documents/contract.docx");
    expect(files.writes).toHaveLength(0);
  });

  // Fault: the flag off still offers suggestions (shipped behaviour must not change).
  it("offers no suggestions when the office flag is off", async () => {
    const { session, files } = await contractSession({ "Documents/contract-v2.docx": fixture("contract-v2.docx") });
    const list = vi.fn(async () => ({ truncated: false, entries: [] }));
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, list }} suggestVersions={false} onClose={() => undefined} />);
    await settle();
    expect(list).not.toHaveBeenCalled();
    expect(screen.queryByText("Compare with")).toBeNull();
  });
});

describe("Compare with earlier versions (OFF-2, WS-9 files.versions)", () => {
  const commit = (n: number) => String(n).repeat(40).slice(0, 40).replace(/[^0-9a-f]/g, "a");

  // Fault: versions from the host are not offered first, or reading one writes a file.
  it("lists earlier versions (not the saved one) and compares with one without touching files", async () => {
    const { session, files } = await contractSession();
    const before = files.bytes("Documents/contract.docx");
    const reads: string[] = [];
    const versions = {
      list: async (path: string) => ({ status: "ok" as const, path, versions: [
        { commit: commit(1), message: "Latest save", date: "2026-12-07T10:00:00Z", author: "Owner" },
        { commit: commit(2), message: "Before legal review", date: "2026-12-06T10:00:00Z", author: "Owner" },
      ] }),
      // The newest commit holds exactly the saved file; the older one is the v2 draft.
      read: async (_path: string, sha: string) => { reads.push(sha); return { bytes: sha === commit(1) ? before! : fixture("contract-v2.docx") }; },
    };
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, versions } as never} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /Before legal review/ }) !== null);
    expect(screen.queryByRole("button", { name: /Latest save/ })).toBeNull();
    reads.length = 0;
    fireEvent.click(screen.getByRole("button", { name: /Before legal review/ }));
    await until(() => screen.queryByRole("article") !== null);
    expect(reads).toEqual([commit(2)]);
    fireEvent.click(screen.getByRole("button", { name: "Apply as tracked changes" }));
    await until(() => session.getState().path === null);
    expect(session.getState()).toMatchObject({ path: null, dirty: true });
    expect(files.writes).toHaveLength(0);
    expect(files.bytes("Documents/contract.docx")).toEqual(before);
  });

  // Fault (Codex P1): the newest commit was dropped unconditionally, so a file whose only commit
  // differs from the saved file had nothing to compare with.
  it("keeps the only version when its content differs from the saved file", async () => {
    const { session, files } = await contractSession();
    const versions = {
      list: async (path: string) => ({ status: "ok" as const, path, versions: [{ commit: commit(3), message: "First draft", date: "2026-12-05T10:00:00Z", author: "Owner" }] }),
      read: async () => ({ bytes: fixture("contract-v2.docx") }),
    };
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, versions } as never} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /First draft/ }) !== null);
  });

  // Fault (Codex P1): with unsaved edits the newest commit (equal to the file on disk) is the useful
  // comparison, since Compare uses the edited document, yet it was hidden.
  it("keeps the newest version while the document has unsaved edits", async () => {
    const { session, files } = await contractSession();
    const saved = files.bytes("Documents/contract.docx")!;
    const versions = {
      list: async (path: string) => ({ status: "ok" as const, path, versions: [{ commit: commit(4), message: "Last commit", date: "2026-12-07T10:00:00Z", author: "Owner" }] }),
      read: async () => ({ bytes: saved }),
    };
    const paragraph = session.requireDocument().getView().body.blocks.find((block) => block.type === "paragraph")!;
    session.apply([{ type: "insertText", at: { blockId: paragraph.id, offset: 0 }, text: "Edited " }]);
    expect(session.getState().dirty).toBe(true);
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, versions } as never} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /Last commit/ }) !== null);
  });

  // Fault (Codex P1): another window replaced the file after it was opened; the newest commit matches
  // the new disk, not the clean editor's older baseline, yet it was hidden.
  it("keeps the newest version when the file on disk changed after the document opened", async () => {
    const { session, files } = await contractSession();
    const replaced = fixture("contract-v2.docx");
    files.put("Documents/contract.docx", replaced);
    const versions = {
      list: async (path: string) => ({ status: "ok" as const, path, versions: [{ commit: commit(5), message: "Saved elsewhere", date: "2026-12-07T11:00:00Z", author: "Owner" }] }),
      read: async () => ({ bytes: replaced }),
    };
    expect(session.getState().dirty).toBe(false);
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, versions } as never} suggestVersions onClose={() => undefined} />);
    await until(() => screen.queryByRole("button", { name: /Saved elsewhere/ }) !== null);
  });

  // Fault: a home without history shows an empty "Earlier versions" list as if there were none to find.
  it("shows no versions section for no_history", async () => {
    const { session, files } = await contractSession();
    const versions = { list: async (path: string) => ({ status: "no_history" as const, path }), read: vi.fn() };
    render(<ComparePanel session={session} editor={fakeEditor() as unknown as DocumentEditorController} files={{ ...files, versions } as never} suggestVersions onClose={() => undefined} />);
    await settle();
    expect(screen.queryByText("Earlier versions")).toBeNull();
  });
});
