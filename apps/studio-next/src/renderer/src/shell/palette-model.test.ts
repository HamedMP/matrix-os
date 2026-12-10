import { describe, expect, it, vi } from "vitest";
import type { CommandDefinition, SessionRow, Tab } from "@/platform/feature";
import { buildPalette, matchScore, type PaletteInput } from "./palette-model";
import { buildSheet, sheetColumns } from "./shortcut-model";

const Icon = () => null;
const command = (id: string, title: string, extra: Partial<CommandDefinition> = {}): CommandDefinition => ({ id, title, run: vi.fn(), ...extra });
const row = (id: string, title: string, extra: Partial<SessionRow> = {}): SessionRow => ({ id, title, computer: "primary", icon: Icon, status: "idle", open: vi.fn(), ...extra });
const tab = (id: string, title: string): Tab => ({ id, kind: "terminal", title, computer: "primary", params: {} });

const input = (overrides: Partial<PaletteInput>): PaletteInput => ({
  query: "",
  recent: [],
  rows: [],
  commands: [],
  rail: [],
  describeTab: (entry) => ({ context: "Main computer", run: () => entry }),
  describeRow: () => ({ context: "matrix-os", run: () => undefined }),
  describeCommand: (entry) => ({ keys: entry.keys ?? null, run: () => undefined }),
  goTo: vi.fn(),
  ...overrides,
});

describe("palette (3b.9 / 3b.10 / 3b.11)", () => {
  it("shows three recent tabs and the Figma actions in Figma order when nothing is typed", () => {
    const sections = buildPalette(input({
      recent: [tab("a", "fix-ci · claude"), tab("b", "Flaky reconnect test"), tab("c", "deploy-check"), tab("d", "older")],
      commands: [command("settings.open", "Open settings"), command("chat.new", "New chat"), command("terminal.new", "New terminal"), command("theme.toggle", "Switch light / dark")],
    }));
    expect(sections.map((section) => section.title)).toEqual(["Recent", "Actions"]);
    expect(sections[0]!.items.map((item) => item.label)).toEqual(["fix-ci · claude", "Flaky reconnect test", "deploy-check"]);
    expect(sections[1]!.items.map((item) => item.label)).toEqual(["New terminal", "New chat", "Open settings"]);
  });

  it("lists places without a rail item under Go to, so they are one click from ⌘K", () => {
    const sections = buildPalette(input({
      commands: [command("terminal.new", "New terminal"), command("agents.board", "Board"), command("orchestration.open", "Matrix orchestrator"), command("swarm.open", "Swarm overview")],
    }));
    expect(sections.map((section) => section.title)).toEqual(["Actions", "Go to"]);
    expect(sections[1]!.items.map((item) => item.label)).toEqual(["Matrix orchestrator", "Board", "Swarm overview"]);
  });

  it("reaches terminal output search (3c.5) and Send to several (3c.6) from the empty ⌘K by their registered ids", () => {
    const sections = buildPalette(input({
      commands: [
        command("terminal.new", "New terminal"), command("terminal-search.open", "Search all terminal output"),
        command("agents.board", "Board"), command("agents.broadcast", "Send to several agents…"),
      ],
    }));
    expect(sections[0]!.items.map((item) => item.label)).toEqual(["New terminal", "Search all terminal output"]);
    expect(sections[1]!.items.map((item) => item.label)).toEqual(["Board", "Send to several agents…"]);
  });

  it("searches terminals and chats first, then actions and destinations, best match first", () => {
    const sections = buildPalette(input({
      query: "reconn",
      rows: [row("1", "Flaky reconnect test"), row("2", "reconnect-soak · shell"), row("3", "dev server")],
      commands: [command("computers.reconnect", "Reconnect"), command("chat.new", "New chat")],
    }));
    expect(sections[0]).toMatchObject({ title: "Terminals & chats" });
    expect(sections[0]!.items.map((item) => item.label)).toEqual(["reconnect-soak · shell", "Flaky reconnect test"]);
    expect(sections[1]!.items.map((item) => item.label)).toEqual(["Reconnect"]);
  });

  it("puts actions first when one matches the typed text better than every session, so ↵ opens it", () => {
    const sections = buildPalette(input({
      query: "Board",
      rows: [row("1", "Port Board to Electron")],
      commands: [command("agents.board", "Board"), command("chat.new", "New chat")],
    }));
    expect(sections.map((section) => section.title)).toEqual(["Actions", "Terminals & chats"]);
    expect(sections[0]!.items[0]!.label).toBe("Board");
  });

  it("offers only commands that take the typed text when nothing matches (3b.11)", () => {
    const run = vi.fn();
    const sections = buildPalette(input({
      query: "kubectl rollout",
      commands: [command("terminal.run", "Run in a new terminal", { queryLabel: (text) => `Run “${text}” in a new terminal` }), command("chat.new", "New chat")],
      describeCommand: () => ({ run }),
    }));
    expect(sections).toHaveLength(1);
    expect(sections[0]!.title).toBeNull();
    expect(sections[0]!.items.map((item) => item.label)).toEqual(["Run “kubectl rollout” in a new terminal"]);
    sections[0]!.items[0]!.run({ query: "kubectl rollout" });
    expect(run).toHaveBeenCalledWith({ query: "kubectl rollout" });
  });

  it("returns nothing (the plain no-results state) when no command can take the text", () => {
    expect(buildPalette(input({ query: "zzqxv", commands: [command("chat.new", "New chat")] }))).toEqual([]);
  });

  it("ranks prefix over word start over substring, and needs every word", () => {
    expect(matchScore("reconnect", "rec")).toBe(0);
    expect(matchScore("flaky reconnect", "rec")).toBe(1);
    expect(matchScore("unreconciled", "rec")).toBe(2);
    expect(matchScore("new terminal", "term new")).toBe(3);
    expect(matchScore("new chat", "term")).toBeNull();
  });
});

describe("shortcut sheet (3b.12)", () => {
  const commands: CommandDefinition[] = [
    command("palette.open", "Command palette", { keys: "mod+k", group: "General", hidden: true }),
    command("terminal.new", "New terminal", { keys: "mod+t", group: "Terminals" }),
    ...Array.from({ length: 9 }, (_, index) => command(`tab.go-${index + 1}`, `Go to tab ${index + 1}`, { keys: `mod+${index + 1}`, group: "Tabs", hidden: true })),
    command("terminal.next-pane", "Next pane", { keys: "mod+]", group: "Panes" }),
    command("terminal.previous-pane", "Previous pane", { keys: "mod+[", group: "Panes" }),
    command("terminal.focus-left", "Focus pane left", { keys: "mod+alt+arrowleft", group: "Panes", hidden: true }),
    command("computers.switch", "Switch computer", { keys: "mod+shift+c", group: "Computers" }),
    command("theme.toggle", "Switch light / dark", { group: "View" }),
  ];

  it("lists only bound keys, collapses families and drops hidden ones (the palette stays)", () => {
    const groups = buildSheet(commands, true);
    const byTitle = Object.fromEntries(groups.map((group) => [group.title, group.rows.map((entry) => [entry.title, entry.keys.join(" ")])]));
    expect(byTitle.General).toEqual([["Command palette", "⌘ K"]]);
    expect(byTitle.Tabs).toEqual([["New terminal", "⌘ T"], ["Go to tab 1–9", "⌘ 1…9"]]);
    expect(byTitle["Terminal panes"]).toEqual([["Move focus", "⌘ [ ]"]]);
    expect(byTitle.Computers).toEqual([["Switch computer", "⌘ ⇧ C"]]);
    expect(JSON.stringify(groups)).not.toContain("light / dark");
  });

  it("names and places rows as Figma 3552:1201 does: Settings, and New chat under Tabs", () => {
    const groups = buildSheet([
      command("settings.open", "Open Settings", { keys: "mod+,", group: "Settings" }),
      command("terminal.new", "New terminal", { keys: "mod+t", group: "Terminals" }),
      command("chat.new", "New chat", { keys: "mod+n", group: "Chat" }),
    ], true);
    const byTitle = Object.fromEntries(groups.map((group) => [group.title, group.rows.map((entry) => entry.title)]));
    expect(byTitle.General).toEqual(["Settings"]);
    expect(byTitle.Tabs).toEqual(["New terminal", "New chat"]);
    expect(byTitle.Chat).toBeUndefined();
  });

  it("filters by the search box and keeps the Figma columns", () => {
    const columns = sheetColumns(buildSheet(commands, true, "switch"));
    expect(columns.map((column) => column.map((group) => group.title))).toEqual([[], [], ["Computers"]]);
  });
});
