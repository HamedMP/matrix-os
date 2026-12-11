// @vitest-environment jsdom
// Outcome (Figma 3b.9 `3037:3696`, 3b.10 `3038:3303`, 3b.11 `3038:3492`): Studio's ⌘K palette searches recent
// terminals and chats plus actions, ranks by the typed words, runs the highlighted row with Enter (⌘↵ in a split),
// and when nothing matches offers to open a terminal or ask Matrix.
// Faults detected: the legacy Desktop palette shape, Enter running the wrong row, a dead end on no results,
// Escape not closing, the split modifier ignored.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MessageSquare, Settings, Terminal } from "lucide-react";
import { createGatewayFilesProvider, type FilesComputer } from "@matrix-os/ui/files-explorer";
import { StudioPalette, type StudioPaletteItem, type StudioPaletteProps } from "@matrix-os/ui/studio";

beforeAll(() => {
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());

function item(id: string, label: string, extra: Partial<StudioPaletteItem> = {}): StudioPaletteItem {
  return { id, label, run: vi.fn(), ...extra };
}

function setup(overrides: Partial<StudioPaletteProps> = {}) {
  const recent = overrides.recent ?? [
    item("t1", "fix-ci · claude", { icon: Terminal, context: "matrix-os · Main computer" }),
    item("c1", "Flaky reconnect test", { icon: MessageSquare, context: "matrix-os · chat" }),
  ];
  const actions = overrides.actions ?? [
    item("new-terminal", "New terminal", { icon: Terminal, context: "in matrix-os", shortcut: "Mod+T" }),
    item("settings", "Open settings", { icon: Settings, shortcut: "Mod+," }),
  ];
  const onOpenChange = vi.fn();
  const fallback = { runInTerminal: vi.fn(), askMatrix: vi.fn() };
  const props = { open: true, onOpenChange, recent, actions, computerLabel: "Main computer", fallback, ...overrides };
  const view = render(<StudioPalette {...props} />);
  return { recent, actions, onOpenChange, fallback, input: screen.getByRole("combobox", { name: "Search terminals, chats, files and actions" }),
    setFiles: (files: StudioPaletteProps["files"]) => view.rerender(<StudioPalette {...props} files={files} />) };
}

function filesComputer(id: string, fetch: typeof globalThis.fetch): FilesComputer {
  return { id, name: id, kind: "cloud", status: "online", provider: createGatewayFilesProvider(`https://${id}.example`, fetch) };
}

function searchResponse(query: string, name: string) {
  return Response.json({ query, results: [{ path: `src/${name}`, name, type: "file", matches: [{ text: name, type: "name" }] }], truncated: false });
}

describe("StudioPalette", () => {
  it("shows Recent then Actions, the computer in the footer, and the first row highlighted", () => {
    setup();
    const list = screen.getByRole("listbox");
    expect(within(list).getByText("Recent")).toBeInTheDocument();
    expect(within(list).getByText("Actions")).toBeInTheDocument();
    expect(within(list).getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Main computer", { selector: ".st-palette-footer *" })).toBeInTheDocument();
  });

  it("filters by the typed words, moves with the arrows and runs the highlighted row with Enter", () => {
    const { actions, input } = setup();
    fireEvent.change(input, { target: { value: "settings" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Open settings")]);
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(actions[0]!.run).toHaveBeenCalledWith({ split: false });
  });

  it("searches the terminal and chat inventory separately from the recent list", () => {
    const closedTab = item("t2", "reconnect-soak", { context: "kiki · Build server" });
    const { input } = setup({ searchItems: [closedTab] });
    expect(screen.queryByText("reconnect-soak")).toBeNull();
    fireEvent.change(input, { target: { value: "reconnect" } });
    const group = screen.getByRole("group", { name: "Terminals & chats" });
    expect(within(group).getByText("kiki · Build server")).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("option"));
    expect(closedTab.run).toHaveBeenCalledWith({ split: false });
  });

  it("searches file names on the bound computer and opens the returned path on that computer", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(searchResponse("reconn", "reconnect.ts"));
    const openFile = vi.fn();
    const { input } = setup({ files: { computer: filesComputer("build", fetch), openFile } });
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "  reconn  " } });
    const group = await screen.findByRole("group", { name: "Files" });
    expect(fetch).toHaveBeenCalledWith("https://build.example/api/files/search?q=reconn&limit=100", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const row = within(group).getByRole("option", { name: /reconnect.ts.*src/ });
    fireEvent.click(row);
    expect(openFile).toHaveBeenCalledWith("build", "src/reconnect.ts");
  });

  it("keeps the highlighted action when file results arrive for the same query", async () => {
    let reply: (response: Response) => void = () => undefined;
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise((resolve) => { reply = resolve; }));
    const openFile = vi.fn();
    const { actions, input } = setup({ files: { computer: filesComputer("build", fetch), openFile } });
    fireEvent.change(input, { target: { value: "settings" } });
    const settings = screen.getByRole("option", { name: /Open settings/ });
    expect(settings).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());

    await act(async () => { reply(searchResponse("settings", "settings.ts")); });
    expect(screen.getByRole("option", { name: /settings.ts/ })).toBeVisible();
    expect(settings).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(actions[1]!.run).toHaveBeenCalledWith({ split: false });
    expect(openFile).not.toHaveBeenCalled();
  });

  it("requires a fresh selection when the selected result belongs to a previous computer", async () => {
    const oldFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(searchResponse("settings", "settings-old.ts"));
    const nextFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(searchResponse("settings", "settings-new.ts"));
    const openFile = vi.fn();
    const { actions, input, setFiles } = setup({ files: { computer: filesComputer("main", oldFetch), openFile } });
    fireEvent.change(input, { target: { value: "settings" } });
    const oldFile = await screen.findByRole("option", { name: /settings-old.ts/ });
    fireEvent.mouseMove(oldFile);
    expect(oldFile).toHaveAttribute("aria-selected", "true");

    setFiles({ computer: filesComputer("build", nextFetch), openFile });
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(actions[1]!.run).not.toHaveBeenCalled();
    const newFile = await screen.findByRole("option", { name: /settings-new.ts/ });
    expect(newFile).toHaveAttribute("aria-selected", "false");
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(openFile).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(newFile).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(openFile).toHaveBeenCalledWith("build", "src/settings-new.ts");
  });

  it("aborts a previous computer's request and ignores its late result after switching computers", async () => {
    let resolveOld!: (result: Response) => void;
    const oldFetch = vi.fn<typeof globalThis.fetch>().mockImplementation(() => new Promise((resolve) => { resolveOld = resolve; }));
    const nextFetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(searchResponse("reconn", "reconnect-new.ts"));
    const openFile = vi.fn();
    const { input, setFiles } = setup({ files: { computer: filesComputer("main", oldFetch), openFile } });
    fireEvent.change(input, { target: { value: "reconn" } });
    await waitFor(() => expect(oldFetch).toHaveBeenCalledOnce());
    expect(screen.queryByText(/No matches for/)).toBeNull();
    setFiles({ computer: filesComputer("build", nextFetch), openFile });
    expect(oldFetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(await screen.findByText("reconnect-new.ts")).toBeInTheDocument();
    await act(async () => { resolveOld(searchResponse("reconn", "reconnect-old.ts")); });
    expect(screen.queryByText("reconnect-old.ts")).toBeNull();
  });

  it("⌘↵ opens the row in a split", () => {
    const { recent, input } = setup();
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(recent[0]!.run).toHaveBeenCalledWith({ split: true });
  });

  it("with no matches offers to open a terminal or ask Matrix", () => {
    const { fallback, input } = setup();
    fireEvent.change(input, { target: { value: "kubectl rollout" } });
    expect(screen.getByText("No matches for “kubectl rollout”")).toBeInTheDocument();
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining("Run “kubectl rollout” in a new terminal"),
      expect.stringContaining("Ask Matrix in a new chat"),
    ]);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fallback.runInTerminal).toHaveBeenCalledWith("kubectl rollout", { split: false });
  });

  it("keeps Open folder available without showing or running fallback commands", () => {
    const openFolder = item("command:studio.open-folder", "Open folder…");
    const { input, onOpenChange } = setup({ recent: [], actions: [openFolder], fallback: undefined });
    fireEvent.change(input, { target: { value: "no such action" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.queryByText(/No matches/)).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(openFolder.run).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "open folder" } });
    expect(screen.getByRole("option", { name: /^Open folder…/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(openFolder.run).toHaveBeenCalledExactlyOnceWith({ split: false });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("Escape closes", () => {
    const { onOpenChange, input } = setup();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
