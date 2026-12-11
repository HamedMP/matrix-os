// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrainNote, BrainWriteNoteRequest } from "../../../packages/contracts/src/brain/index";
import { BrainSurface } from "../../../packages/ui/src/brain/BrainSurface";
import { BrainConflictError, BrainRequestError, type BrainClient } from "../../../packages/ui/src/brain/brain-client";
import { registerBrainStudio } from "../../../packages/ui/src/brain/studio-registration.js";
import { registerStudioCommand, sidebarPanes } from "../../../packages/ui/src/studio/registry/registries.js";

afterEach(cleanup);

const at = "2026-12-08T00:00:00.000Z";
const etag = (n: number) => n.toString(16).padStart(32, "0");

/** In-memory vault with the gateway's save rule: a save must name the current etag. */
function fakeVault(initial: Record<string, string>) {
  let version = 1;
  const notes = new Map<string, BrainNote>(Object.entries(initial).map(([path, content]) => [path, { path, content, etag: etag(version++), updatedAt: at }]));
  const writes: BrainWriteNoteRequest[] = [];
  const client: BrainClient = {
    status: async () => ({ enabled: true, state: "ready", computerName: "Main computer", vaultPath: "~/brain", noteCount: notes.size, initialized: true, checkedAt: at }),
    vault: {
      tree: async (dir = "") => {
        const inDir = [...notes.keys()].filter((path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "") === dir);
        const folders = dir === "" ? [...new Set([...notes.keys()].filter((path) => path.includes("/")).map((path) => path.split("/")[0]!))] : [];
        return {
          dir,
          entries: [
            ...folders.map((name) => ({ path: name, name, kind: "folder" as const, noteCount: [...notes.keys()].filter((path) => path.startsWith(`${name}/`)).length })),
            ...inDir.map((path) => ({ path, name: path.split("/").at(-1)!, kind: "note" as const, updatedAt: at })),
          ],
          nextCursor: null,
        };
      },
      read: async (path) => {
        const note = notes.get(path);
        if (!note) throw new BrainRequestError(404, "not_found");
        return note;
      },
      write: async (input) => {
        writes.push(input);
        const current = notes.get(input.path) ?? null;
        if ((current?.etag ?? null) !== input.baseEtag) throw new BrainConflictError(current);
        const note = { path: input.path, content: input.content, etag: etag(version++), updatedAt: at };
        notes.set(input.path, note);
        return { path: note.path, etag: note.etag, updatedAt: at, created: current === null };
      },
      remove: vi.fn(),
      restore: vi.fn(),
      move: vi.fn(),
    },
    notes: {
      backlinks: async (path) => ({ path, linked: [], unlinked: [] }),
      linkMentions: vi.fn(),
    },
    search: vi.fn(),
    index: async () => ({ mode: "native" as const, indexed: notes.size, limitReached: false }),
    daily: { get: vi.fn(), open: vi.fn() },
    captures: { create: vi.fn(), undo: vi.fn(), detect: vi.fn() },
    askSources: vi.fn(),
    ask: vi.fn(),
    events: { subscribe: () => () => undefined },
  };
  /** Another device saves the note. */
  const editElsewhere = (path: string, content: string) => notes.set(path, { path, content, etag: etag(version++), updatedAt: at });
  return { client, notes, writes, editElsewhere };
}

async function openIdea(client: BrainClient) {
  render(<BrainSurface client={client} computerName="Main computer" />);
  fireEvent.click(await screen.findByRole("treeitem", { name: /Inbox/ }));
  fireEvent.click(await screen.findByRole("treeitem", { name: /Idea/ }));
  // A note with content opens rendered; Edit switches to the Markdown text.
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const editor = await screen.findByLabelText("Note text") as HTMLTextAreaElement;
  await waitFor(() => expect(editor.value).toBe("first draft"));
  return editor;
}

describe("Brain note editor conflicts", () => {
  it("keeps edit, Ask and Trash together in one note action group", async () => {
    const vault = fakeVault({ "Inbox/Idea.md": "first draft" });
    await openIdea(vault.client);
    const actions = screen.getByRole("group", { name: "Note actions" });
    expect(within(actions).getByRole("button", { name: "Preview" })).toBeVisible();
    expect(within(actions).getByRole("button", { name: "Ask about this note" })).toBeVisible();
    expect(within(actions).getByRole("button", { name: "Move note to Trash" })).toBeVisible();
  });

  it("keeps the local text visible when a save loses the race", async () => {
    const vault = fakeVault({ "Inbox/Idea.md": "first draft" });
    const editor = await openIdea(vault.client);
    vault.editElsewhere("Inbox/Idea.md", "their text");
    fireEvent.change(editor, { target: { value: "my text" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("changed somewhere else");
    expect(editor.value).toBe("my text");
    expect(vault.notes.get("Inbox/Idea.md")!.content).toBe("their text");
  });

  it("Keep mine saves the local text over the server copy's etag", async () => {
    const vault = fakeVault({ "Inbox/Idea.md": "first draft" });
    const editor = await openIdea(vault.client);
    vault.editElsewhere("Inbox/Idea.md", "their text");
    const theirEtag = vault.notes.get("Inbox/Idea.md")!.etag;
    fireEvent.change(editor, { target: { value: "my text" } });
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    await waitFor(() => expect(vault.notes.get("Inbox/Idea.md")!.content).toBe("my text"));
    expect(vault.writes.at(-1)).toEqual({ path: "Inbox/Idea.md", content: "my text", baseEtag: theirEtag });
    expect(editor.value).toBe("my text");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("Use theirs replaces the local text with the server copy", async () => {
    const vault = fakeVault({ "Inbox/Idea.md": "first draft" });
    const editor = await openIdea(vault.client);
    vault.editElsewhere("Inbox/Idea.md", "their text");
    fireEvent.change(editor, { target: { value: "my text" } });
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(editor.value).toBe("their text");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(vault.notes.get("Inbox/Idea.md")!.content).toBe("their text");
  });

  it("shows the empty vault (L6.3) with New note, which creates an Inbox note", async () => {
    const vault = fakeVault({});
    render(<BrainSurface client={vault.client} computerName="Main computer" />);
    expect(await screen.findByText("Your brain is empty")).toBeTruthy();
    expect(screen.getByText("Start a note or connect your tools.")).toBeTruthy();
    expect(screen.queryByText(/Meet your brain/)).toBeNull();
    const empty = screen.getByText("Your brain is empty").closest(".mxb-empty") as HTMLElement;
    fireEvent.click(within(empty).getByRole("button", { name: /New note/ }));
    await waitFor(() => expect(vault.notes.has("Inbox/Untitled.md")).toBe(true));
    expect(vault.writes[0]).toMatchObject({ path: "Inbox/Untitled.md", baseEtag: null });
  });

  it("opens the note from the mounted Studio pane and keeps the selected note when navigation returns inline", async () => {
    const vault = fakeVault({ "Inbox/Idea.md": "first draft" });
    const remove = registerBrainStudio({ openTab: vi.fn(), openSettings: vi.fn() });
    const openMemory = vi.fn();
    const removeMemory = registerStudioCommand({ id: "memory.open", title: "Memory", group: "Navigate", flag: "studio_v2_chat", run: openMemory });
    try {
      const Pane = sidebarPanes.get("brain")?.component;
      expect(Pane).toBeDefined();
      const view = (showPane: boolean, active?: boolean, memoryAvailable = false) => (
        <>
          <div data-testid="studio-sidebar">{showPane && Pane ? <Pane /> : null}</div>
          <div data-testid="main-pane">
            <BrainSurface client={vault.client} computerName="Main computer" studioActive={active} memoryAvailable={memoryAvailable} />
          </div>
        </>
      );
      const { rerender } = render(view(true, true, true));
      const rail = within(screen.getByTestId("studio-sidebar"));
      const main = within(screen.getByTestId("main-pane"));
      fireEvent.click(await rail.findByRole("treeitem", { name: /Inbox/ }));
      const leaf = await rail.findByRole("treeitem", { name: /Idea/ });
      fireEvent.click(leaf);
      const note = await main.findByText("first draft");
      expect.soft(leaf.closest(".ph-no-capture")).not.toBeNull();
      expect.soft(note.closest(".ph-no-capture")).not.toBeNull();
      const ask = main.getByRole("button", { name: "Ask about this note" });
      const capture = main.getByRole("button", { name: /^Capture/ });
      expect.soft(capture.closest("header")).toBe(ask.closest("header"));
      expect(main.queryByRole("navigation", { name: "Brain views" })).not.toBeInTheDocument();
      fireEvent.click(rail.getByRole("button", { name: "Memory" }));
      expect(openMemory).toHaveBeenCalledOnce();

      rerender(view(true, true));
      expect(rail.queryByRole("button", { name: "Memory" })).not.toBeInTheDocument();

      rerender(view(true, false));
      expect(rail.queryByRole("navigation", { name: "Brain views" })).not.toBeInTheDocument();

      rerender(view(false, true));
      expect(await main.findByRole("navigation", { name: "Brain views" })).toBeInTheDocument();
      expect(main.getByText("first draft")).toBeInTheDocument();

      rerender(view(false));
      expect(main.getByRole("navigation", { name: "Brain views" })).toBeInTheDocument();
      expect.soft(main.getByText("first draft").closest(".ph-no-capture")).not.toBeNull();
    } finally {
      removeMemory();
      remove();
    }
  });

  it("uses the Linux shortcut hints for capture, search and note editing", async () => {
    const vault = fakeVault({ "Inbox/Idea.md": "first draft" });
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    try {
      render(<BrainSurface client={vault.client} computerName="Main computer" />);
      const capture = await screen.findByRole("button", { name: "Capture Ctrl+Shift+C" });
      expect(capture).toHaveAttribute("title", "Capture to Brain (Ctrl+Shift+C)");
      const sidebar = within(await screen.findByRole("navigation", { name: "Brain views" }));
      expect.soft(sidebar.getByRole("button", { name: /Search/ })).toHaveAttribute("title", "Search your brain (Ctrl+Shift+F or /)");
      fireEvent.click(await screen.findByRole("treeitem", { name: /Inbox/ }));
      fireEvent.click(await screen.findByRole("treeitem", { name: /Idea/ }));
      const edit = await screen.findByRole("button", { name: "Edit" });
      expect.soft(edit).toHaveAttribute("title", "Edit the Markdown (Ctrl+Shift+E)");
      fireEvent.click(edit);
      expect.soft(await screen.findByRole("button", { name: "Preview" })).toHaveAttribute("title", "Show the rendered note (Ctrl+Shift+E)");
    } finally {
      platform.mockRestore();
    }
  });
});
