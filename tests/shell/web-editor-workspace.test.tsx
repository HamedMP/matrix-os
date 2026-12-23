// @vitest-environment jsdom

import React from "react";
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WebEditorWorkspace } from "../../shell/src/components/editor/WebEditorWorkspace";
import { useWebEditor } from "../../shell/src/components/editor/web-editor-store";

vi.mock("@/hooks/useTheme", () => ({ useTheme: () => ({}) }));

const file = "notes.txt";
let disk: string;
let writes: string[];
let revision: number;
const etag = () => '"' + String(revision).padStart(64, "0") + '"';

// The workspace loads CodeEditor lazily. Load it here, or the first test spends findByRole's
// one-second wait on importing CodeMirror and fails on a busy CI runner.
beforeAll(async () => {
  await import("../../shell/src/components/preview-window/CodeEditor");
}, 30_000);

beforeEach(() => {
  const gateway = window.location.origin;
  disk = "Alpha\r\nBeta\nGamma\r";
  writes = [];
  revision = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/api/files/list") return Response.json({ entries: [{ name: file, type: "file" }] });
    if (url.pathname !== "/api/files/blob" || url.searchParams.get("path") !== file) return new Response(null, { status: 404 });
    if (init?.method !== "PUT") return new Response(disk, { headers: { ETag: etag() } });
    if (url.searchParams.get("force") !== "true" && new Headers(init.headers).get("If-Match") !== etag()) {
      return Response.json({ error: "file_changed" }, { status: 412 });
    }
    disk = String(init.body);
    revision += 1;
    writes.push(disk);
    return Response.json({ ok: true }, { headers: { ETag: etag() } });
  }));
  useWebEditor.getState().setScope("workspace-test", gateway);
});

afterEach(() => {
  cleanup();
  useWebEditor.getState().setScope(null, window.location.origin);
  vi.unstubAllGlobals();
});

async function openFile() {
  render(<WebEditorWorkspace />);
  fireEvent.click(await screen.findByRole("treeitem", { name: file }));
  const textbox = await screen.findByRole("textbox", { name: "Edit " + file });
  const container = textbox.closest<HTMLElement>(".cm-editor");
  const view = container && EditorView.findFromDOM(container);
  if (!view) throw new Error("The workspace did not mount the CodeMirror editor");
  return { textbox, view };
}

describe("Web Editor workspace controls", () => {
  it("writes exact file bytes through Save and Ctrl+S without rewriting existing separators", async () => {
    const { textbox, view } = await openFile();
    act(() => view.dispatch({ changes: { from: 6, to: 10, insert: "Bravo" } }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toEqual(["Alpha\r\nBravo\nGamma\r"]));

    act(() => view.dispatch({ changes: { from: 0, to: 5, insert: "First\nHeading" } }));
    fireEvent.keyDown(textbox, { key: "s", ctrlKey: true });
    await waitFor(() => expect(writes).toEqual(["Alpha\r\nBravo\nGamma\r", "First\r\nHeading\r\nBravo\nGamma\r"]));
  });

  it.each([
    { name: "deleting between two breaks", initial: "Alpha\rMiddle\nOmega", from: 6, to: 12, insert: "", body: "Alpha\r\r\nOmega" },
    { name: "replacing a region with a blank line", initial: "Alpha\rMiddle\nOmega", from: 0, to: 18, insert: "First\n\nLast", body: "First\r\r\nLast" },
    { name: "deleting after consecutive CR breaks", initial: "Alpha\r\rMiddle\nOmega", from: 7, to: 13, insert: "", body: "Alpha\r\r\r\nOmega" },
  ])("keeps adjacent CR and LF breaks distinct when $name", async ({ initial, from, to, insert, body }) => {
    disk = initial;
    const { view } = await openFile();

    act(() => view.dispatch({ changes: { from, to, insert } }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writes).toEqual([body]));
    expect(disk.replace(/\r\n?/g, "\n")).toBe(view.state.doc.toString());
  });

  it("keeps a dirty draft on Cancel and drops it only after Discard", async () => {
    const { view } = await openFile();
    act(() => view.dispatch({ changes: { from: 0, to: 5, insert: "Draft" } }));
    const close = screen.getByRole("button", { name: "Close " + file });
    fireEvent.click(close);
    const dialog = () => within(screen.getByRole("dialog", { name: "Discard unsaved changes?" }));
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("tab", { name: file })).toBeTruthy();
    expect(view.state.doc.toString()).toBe("Draft\nBeta\nGamma\n");

    fireEvent.click(close);
    fireEvent.click(dialog().getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("tab", { name: file })).toBeNull();
    expect(writes).toEqual([]);
  });

  it("keeps the draft on conflict and only overwrites after confirmation", async () => {
    const { view } = await openFile();
    act(() => view.dispatch({ changes: { from: 0, to: 5, insert: "Draft" } }));
    disk = "Another writer's version";
    revision += 1;
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText("This file changed on disk.");
    expect(view.state.doc.toString()).toBe("Draft\nBeta\nGamma\n");
    expect(disk).toBe("Another writer's version");
    fireEvent.click(screen.getByRole("button", { name: "Overwrite" }));
    const dialog = () => within(screen.getByRole("dialog", { name: "Overwrite the file on disk?" }));
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Overwrite" }));
    fireEvent.click(dialog().getByRole("button", { name: "Overwrite" }));
    await screen.findByText("Saved");
    expect(disk).toBe("Draft\r\nBeta\nGamma\r");
  });
});
