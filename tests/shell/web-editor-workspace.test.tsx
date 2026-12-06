// @vitest-environment jsdom

import React from "react";
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebEditorWorkspace } from "../../shell/src/components/editor/WebEditorWorkspace";
import { useWebEditor } from "../../shell/src/components/editor/web-editor-store";

vi.mock("@/hooks/useTheme", () => ({ useTheme: () => ({}) }));

const file = "notes.txt";
let disk: string;
let writes: string[];

beforeEach(() => {
  const gateway = window.location.origin;
  disk = "Alpha\r\nBeta\nGamma\r";
  writes = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === "/api/files/list") return Response.json({ entries: [{ name: file, type: "file" }] });
    if (url.pathname !== "/api/files/blob" || url.searchParams.get("path") !== file) return new Response(null, { status: 404 });
    if (init?.method !== "PUT") return new Response(disk);
    expect(url.searchParams.get("force")).toBe("true");
    disk = String(init.body);
    writes.push(disk);
    return Response.json({ ok: true });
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
});
