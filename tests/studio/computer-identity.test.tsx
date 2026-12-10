// @vitest-environment jsdom
// Computer identity (Figma section 89 `3431:237035`; requests/computer-identity-tabs.md): each computer gets an
// emoji + color, deterministic per id (Main computer = 🐇 violet), distinct colors while there are colors left.
// Tabs show the mark (not a name chip) when tabs span computers; with one computer there is no mark.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assignComputerIdentities, COMPUTER_COLORS, COMPUTER_EMOJI, TabBar, type TabView } from "@matrix-os/ui/studio";

afterEach(cleanup);

describe("computer identity", () => {
  it("Main computer is 🐇 violet; others are deterministic and use distinct colors", () => {
    const ids = ["computer:primary", "ssh:build-server", "local", "computer:preview-1"];
    const first = assignComputerIdentities(ids);
    expect(first.get("computer:primary")).toEqual({ emoji: "🐇", color: "violet" });
    expect(assignComputerIdentities(ids)).toEqual(first);
    expect(new Set([...first.values()].map((identity) => identity.color)).size).toBe(ids.length);
    expect(new Set([...first.values()].map((identity) => identity.emoji)).size).toBe(ids.length);
    for (const identity of first.values()) {
      expect(COMPUTER_COLORS).toContain(identity.color);
      expect(COMPUTER_EMOJI).toContain(identity.emoji);
    }
  });

  it("a computer keeps its identity when others come and go", () => {
    const alone = assignComputerIdentities(["ssh:build-server"]).get("ssh:build-server");
    const together = assignComputerIdentities(["ssh:build-server", "ssh:kiki-staging"]).get("ssh:build-server");
    expect(together).toEqual(alone);
  });
});

// Figma Status bar · computers `3432:237192`: many computers → stacked marks + "N computers"; one → plain.
describe("status bar computer marks", () => {
  it("stacks the computers' marks when there are several, and none for one", async () => {
    const { FleetStatus } = await import("@matrix-os/ui/studio");
    const health = { tone: "ok" as const, text: "3 computers", reconnecting: 0 };
    const marks = [{ emoji: "🐇", color: "violet" as const }, { emoji: "🦊", color: "brown" as const }, { emoji: "🐙", color: "pink" as const }];
    const view = render(<FleetStatus health={health as never} marks={marks} />);
    expect(screen.getByText("3 computers").closest(".st-status-item")).toHaveTextContent("🐇🦊🐙");
    view.unmount();
    render(<FleetStatus health={{ ...health, text: "Main computer" } as never} marks={marks.slice(0, 1)} />);
    expect(screen.getByText("Main computer").closest(".st-status-item")).not.toHaveTextContent("🐇");
  });

  // Figma section 89 (3435:237907): one computer reads its name with its kind's icon (a cloud for a Matrix computer),
  // then the active tab's branch. Fault: the stack/server icon for one computer, the branch missing.
  it("one computer shows its kind icon, then the active tab's branch", async () => {
    const { FleetStatus, STUDIO_COMPUTER_ICONS } = await import("@matrix-os/ui/studio");
    const health = { tone: "ok" as const, text: "Main computer", reconnecting: 0, offline: 0, total: 1, healthy: true, kind: "matrix" as const };
    const { container } = render(<FleetStatus health={health} branch="fix-ci" />);
    const item = screen.getByText("Main computer").closest(".st-status-item")!;
    const cloud = render(<STUDIO_COMPUTER_ICONS.matrix />).container.querySelector("svg")!;
    expect(item.querySelector("svg")?.getAttribute("class")).toBe(cloud.getAttribute("class"));
    expect(container).toHaveTextContent("fix-ci");
  });
});

describe("sidebar computer marks", () => {
  it("each computer row leads with the same mark the tabs use; none with one computer", async () => {
    const { StudioSidebar, FIXTURE_COMPUTERS, assignComputerIdentities: assign } = await import("@matrix-os/ui/studio");
    const computers = FIXTURE_COMPUTERS.slice(0, 2);
    const identities = assign(computers.map((c) => c.id));
    const view = render(<StudioSidebar computers={computers} rows={[]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} />);
    for (const computer of computers) {
      expect(screen.getByRole("option", { name: new RegExp(computer.label) })).toHaveTextContent(identities.get(computer.id)!.emoji);
    }
    view.unmount();
    render(<StudioSidebar computers={computers.slice(0, 1)} rows={[]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} />);
    expect(screen.getByRole("option", { name: new RegExp(computers[0]!.label) }).querySelector(".st-computer-mark")).toBeNull();
  });
});

describe("tab computer marks", () => {
  const main = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const, identity: { emoji: "🐇", color: "violet" as const } };
  const mac = { name: "This Mac", kind: "local" as const, connection: "connected" as const, identity: { emoji: "🦊", color: "brown" as const } };
  const bar = (tabs: TabView[], activeId = tabs[0]!.id) => render(<TabBar tabs={tabs} activeId={activeId} onActivate={vi.fn()} onClose={vi.fn()} />);

  it("shows each tab's computer mark when tabs span computers, and the active tab's accent", () => {
    bar([
      { id: "a", title: "warp-fix · claude", kind: "terminal", computer: main },
      { id: "b", title: "noble · shell", kind: "terminal", computer: mac },
    ]);
    expect(screen.getByRole("tab", { name: /warp-fix/ })).toHaveAccessibleName(/Main computer/);
    expect(screen.getByRole("tab", { name: /warp-fix/ })).toHaveTextContent("🐇");
    expect(screen.getByRole("tab", { name: /noble/ })).toHaveAccessibleName(/This Mac/);
    expect(screen.getByRole("tab", { name: /noble/ })).toHaveTextContent("🦊");
    expect(screen.getByRole("tab", { name: /warp-fix/ })).not.toHaveTextContent("Main computer");
    expect(screen.getByRole("tab", { name: /warp-fix/ }).closest(".st-tab")).toHaveAttribute("data-accent", "violet");
  });

  it("shows no mark and no name with one computer", () => {
    bar([
      { id: "a", title: "Terminal", kind: "terminal", computer: main },
      { id: "b", title: "Agents", kind: "app", computer: main },
    ]);
    expect(screen.getByRole("tab", { name: /Terminal/ })).not.toHaveTextContent("🐇");
    expect(screen.getByRole("tab", { name: /Terminal/ })).not.toHaveTextContent("Main computer");
    expect(screen.getByRole("tab", { name: /Terminal/ }).closest(".st-tab")).not.toHaveAttribute("data-accent");
  });
});

// Hamed (2026-12-10): the marks "don't look great". Figma Studio/Computer mark `3431:237118` and the Icon and
// color picker `3433:237374` define the glyph, tile and lists; these keep the shipped code to them.
describe("computer mark matches Figma section 89", () => {
  it("offers the picker's 24 emoji and 16 icons, in Figma's order", async () => {
    const { COMPUTER_ICONS } = await import("@matrix-os/ui/studio");
    expect(COMPUTER_EMOJI).toHaveLength(24);
    expect(COMPUTER_EMOJI.slice(-3)).toEqual(["🚀", "🌙", "🧊"]);
    expect(COMPUTER_ICONS).toEqual(["cloud", "laptop", "server", "monitor", "cpu", "hard-drive", "box", "globe",
      "rabbit", "brain", "zap", "flame", "house", "building-2", "package", "terminal"]);
  });

  it("draws an icon identity as its Lucide glyph and an emoji identity as its emoji", async () => {
    const { ComputerMark } = await import("@matrix-os/ui/studio");
    render(<><ComputerMark identity={{ color: "brown", emoji: "🐙", icon: "server" }} label="build-server" />
      <ComputerMark identity={{ color: "violet", emoji: "🐇" }} label="Main computer" /></>);
    const icon = screen.getByRole("img", { name: "build-server" });
    expect(icon).toHaveAttribute("data-style", "icon");
    expect(icon.querySelector("svg")).not.toBeNull();
    expect(icon.textContent).toBe("");
    expect(screen.getByRole("img", { name: "Main computer" })).toHaveTextContent("🐇");
  });

  it("ships Figma's glyph sizes and solid accent border, and dims an offline row's mark", async () => {
    const { readFile } = await import("node:fs/promises");
    const { resolve } = await import("node:path");
    const css = await readFile(resolve(process.cwd(), "packages/ui/src/studio/studio.css"), "utf8");
    const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/[[\]().]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
    expect(rule(".st-computer-mark")).toMatch(/border:\s*1px solid var\(--st-computer-accent\)/);
    expect(rule('.st-computer-mark[data-size="sm"]')).toMatch(/font-size:\s*11px/);
    expect(rule('.st-computer-mark[data-size="lg"]')).toMatch(/font-size:\s*17px/);
    expect(rule('[data-dim="true"] > .st-computer-mark')).toMatch(/opacity:\s*0?\.5/);
  });
});
