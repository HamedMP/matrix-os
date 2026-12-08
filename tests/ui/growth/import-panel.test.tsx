// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { deriveImportSources } from "../../../packages/contracts/src/growth/index.js";
import { ImportSourcesList } from "../../../packages/ui/src/chat-import/ImportSourcesList.js";
import type { LocalChatLibraryState } from "../../../packages/ui/src/chat-import/import-state.js";

/**
 * 3g.7 / 81.10 source list (spec 2793 R-IMP-1, R-IMP-3). Faults detected: a
 * row that does not say where it looks or what it found, a missing source
 * shown as ready, zero shown as success, a count skeleton that flashes, export
 * uploads offered before export import exists, and the web offering local
 * discovery it cannot do.
 */
afterEach(() => { cleanup(); vi.useRealTimers(); });

function library(partial: Partial<LocalChatLibraryState> = {}): LocalChatLibraryState {
  const sources = [
    ...Array.from({ length: 214 }, (_, index) => ({ sourceKey: `c${index}`, harness: "codex" as const, title: "t", rawBytes: 1, updatedAt: "2026-12-08T00:00:00.000Z" })),
  ];
  return { sources, loading: false, error: null, limited: false, refresh: vi.fn(), ...partial };
}

describe("deriveImportSources", () => {
  it("states where each source looks and what it found; zero is 'not found' with the path", () => {
    const rows = deriveImportSources({ discovery: { loading: false, error: false, counts: { codex: 214 } }, exportsEnabled: false, deviceLabel: "this Mac" });
    expect(rows.map((row) => row.detail)).toEqual([
      "Upload the .zip from Settings → Data controls → Export data · coming soon",
      "Upload conversations.json or the .zip from Settings → Privacy → Export data · coming soon",
      "Upload the Takeout .zip with Gemini Apps selected (My Activity format: JSON) · coming soon",
      "Found 214 sessions in ~/.codex",
      "Not found on this computer · looks in ~/.claude",
    ]);
    expect(rows[3]).toMatchObject({ title: "Codex sessions on this Mac", state: "found", count: 214 });
    expect(rows[4]).toMatchObject({ state: "not_found", count: 0 });
  });

  it("offers no local discovery on the web", () => {
    const rows = deriveImportSources({ discovery: null, exportsEnabled: true });
    expect(rows.filter((row) => row.kind.endsWith("_local")).every((row) => row.action === "none")).toBe(true);
    expect(rows.filter((row) => row.action === "upload").every((row) => row.action === "upload" && row.enabled)).toBe(true);
  });
});

describe("ImportSourcesList", () => {
  it("imports only from a found source and never from a missing one", () => {
    const onImportLocal = vi.fn();
    render(<ImportSourcesList library={library()} exportsEnabled={false} onImportLocal={onImportLocal}/>);
    const buttons = screen.getAllByRole("button", { name: "Import" });
    expect(buttons[0]).toBeEnabled();
    expect(buttons[1]).toBeDisabled();
    fireEvent.click(buttons[0]!);
    expect(onImportLocal).toHaveBeenCalledWith("codex");
    for (const button of screen.getAllByRole("button", { name: "Choose file" })) expect(button).toBeDisabled();
    expect(screen.getByText("Imports go to your Main computer only. Nothing is shared.")).toBeInTheDocument();
  });

  it("shows the counting copy only after 150 ms", async () => {
    vi.useFakeTimers();
    render(<ImportSourcesList library={library({ loading: true, sources: [] })} exportsEnabled={false}/>);
    expect(screen.queryByText("Looking in ~/.codex…")).not.toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(160); });
    expect(screen.getByText("Looking in ~/.codex…")).toBeInTheDocument();
  });
});

describe("ChatGPT export upload in the import panel (D2)", () => {
  async function panel(transport?: import("../../../packages/contracts/src/growth/index.js").ChatGptUploadTransport) {
    const { ChatImportPanel } = await import("../../../packages/ui/src/chat-import/ChatImportPanel.js");
    const httpTransport = { request: vi.fn(async () => ({})), put: vi.fn() } as never;
    return render(<ChatImportPanel transport={httpTransport} sourcesV2 chatgptUpload={transport}/>);
  }

  function fakeTransport(finalState: Record<string, unknown>) {
    const job = "a".repeat(32);
    let polls = 0;
    return {
      calls: [] as string[],
      async json(method: "GET" | "POST" | "DELETE", path: string) {
        this.calls.push(`${method} ${path}`);
        if (method === "POST" && path === "/api/chats/imports/chatgpt") return { jobId: job, partBytes: 8 * 1024 * 1024, partCount: 1 };
        if (method === "GET") return (polls += 1) > 1 ? finalState : { state: "importing", imported: 0 };
        return {};
      },
      putPart: vi.fn(async () => {}),
    };
  }

  it("uploads a Claude export from the Claude row to the Claude import route", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const transport = fakeTransport({ state: "done", imported: 2, deduplicated: 0, failed: 0 });
    transport.json = async function (method: "GET" | "POST" | "DELETE", path: string) {
      this.calls.push(`${method} ${path}`);
      if (method === "POST" && path === "/api/chats/imports/claude") return { jobId: "b".repeat(32), partBytes: 8 * 1024 * 1024, partCount: 1 };
      if (method === "GET") return { state: "done", imported: 2, deduplicated: 0, failed: 0 };
      return {};
    };
    const { container } = await panel(transport);
    const input = container.querySelectorAll('input[type="file"]')[1] as HTMLInputElement;
    expect(input.accept).toContain(".json");
    await act(async () => { fireEvent.change(input, { target: { files: [new File(["[]"], "conversations.json", { type: "application/json" })] } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500); });
    expect(transport.calls[0]).toBe("POST /api/chats/imports/claude");
    expect(screen.getByRole("status")).toHaveTextContent("Imported 2 chats.");
  });

  it("offers the ChatGPT, Claude and Gemini rows, uploads the chosen file and reports what was imported", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const transport = fakeTransport({ state: "done", imported: 3, deduplicated: 1, failed: 0 });
    const { container } = await panel(transport);
    const buttons = screen.getAllByRole("button", { name: "Choose file" });
    expect(buttons.map((button) => (button as HTMLButtonElement).disabled)).toEqual([false, false, false]);
    const input = container.querySelector('input[type="file"][accept=".zip,application/zip"]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [new File(["zipbytes"], "export.zip", { type: "application/zip" })] } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(screen.getByRole("status")).toHaveTextContent("Imported 3 chats, 1 already imported.");
    expect(transport.putPart).toHaveBeenCalledTimes(1);
  });

  it("shows allowlisted copy for a refused file", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const transport = fakeTransport({ state: "failed", errorCode: "import_invalid_archive", imported: 0 });
    const { container } = await panel(transport);
    const input = container.querySelector('input[type="file"][accept=".zip,application/zip"]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files: [new File(["x"], "notes.zip")] } }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(screen.getByRole("alert")).toHaveTextContent("That file isn't a chat export.");
  });

  it("keeps every export row 'coming soon' without an upload transport", async () => {
    await panel(undefined);
    expect(screen.getAllByRole("button", { name: "Choose file" }).every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    expect(screen.getByText(/Data controls → Export data · coming soon/)).toBeInTheDocument();
  });
});
