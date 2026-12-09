// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpaceNote } from "@matrix-os/contracts/agents-orchestration";
import { SharedNotes } from "../../../packages/ui/src/agents/SharedNotes.js";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client.js";

const NOW = Date.parse("2026-12-09T10:00:00Z");
const note = (id: string, author: string, text: string, minutesAgo: number): SpaceNote => ({
  id: `00000000-0000-4000-8000-00000000000${id}`, author, text, createdAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
});

function clientWith(notes: SpaceNote[], append: (nodeId: string, text: string) => Promise<SpaceNote>) {
  return { nodes: { notes: vi.fn(async () => ({ notes, olderEvicted: 0 })), appendNote: vi.fn(append) } } as unknown as AgentsClient;
}

describe("80.6 shared notes", () => {
  afterEach(cleanup);

  // Faults: notes without author/age, or the scope ("every child reads these") unstated, as in Figma 80.6.
  it("lists each note with its author and age, and says who reads them", async () => {
    const client = clientWith([note("1", "fix-ci", "Plan: fix reconnect race, then tests.", 4), note("2", "api-tests", "2 flaky tests isolated.", 0)], async () => { throw new Error("unused"); });
    render(<SharedNotes client={client} nodeId="root" now={NOW} />);
    const section = screen.getByRole("region", { name: "Shared notes" });
    const items = await within(section).findAllByRole("listitem");
    expect(items[0]).toHaveTextContent("fix-ci");
    expect(items[0]).toHaveTextContent("4m");
    expect(items[0]).toHaveTextContent("Plan: fix reconnect race, then tests.");
    expect(items[1]).toHaveTextContent("now");
    expect(within(section).getByText("Shared with all child agents.")).toBeTruthy();
  });

  // Faults: a saved note does not appear, or a failed save clears the draft.
  it("appends a note, and keeps the draft with an error when saving fails", async () => {
    let fail = false;
    const client = clientWith([], async (_nodeId, text) => {
      if (fail) throw new Error("offline");
      return note("3", "you", text, 0);
    });
    render(<SharedNotes client={client} nodeId="root" now={NOW} />);
    const box = await screen.findByRole("textbox", { name: "Add a note" }) as HTMLInputElement;
    fireEvent.change(box, { target: { value: "Merge only when green." } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Merge only when green.")).toBeTruthy();
    expect(box.value).toBe("");
    fail = true;
    fireEvent.change(box, { target: { value: "Second" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Note not saved. Try again.");
    await waitFor(() => expect(box.value).toBe("Second"));
  });

  // Faults (review): "Retry" text with nothing to press; a double click posting the note twice.
  it("retries a failed load, and locks Add while a note is saving", async () => {
    let finish: (value: SpaceNote) => void = () => undefined;
    const client = clientWith([], () => new Promise((resolve) => { finish = resolve; }));
    const load = vi.mocked(client.nodes.notes);
    load.mockRejectedValueOnce(new Error("offline"));
    render(<SharedNotes client={client} nodeId="root" now={NOW} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Notes unavailable.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No notes yet. Children read these with matrix read.")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByRole("textbox", { name: "Add a note" }), { target: { value: "Once" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(client.nodes.appendNote).toHaveBeenCalledTimes(1);
    finish(note("4", "you", "Once", 0));
    expect(await screen.findByText("Once")).toBeTruthy();
  });
});
