// Sidebar option A, slice 2 (requests/sidebar-option-a.md "Row seam" and "Herdr group data"; Figma 95.1 `3566:282258`,
// 95.14 `3592:731`): agents hold their subagents and terminals, splits hold their panes, in every Group by; a read-only
// Herdr group per session.
// Faults detected: a terminal listed twice (under its agent and loose) or never; an agent adopting a terminal of another
// incarnation; a subagent nesting under a parent on another computer or runtime slot; a parent cycle hanging or dropping
// rows; split panes listed loose; nesting lost in a grouping; a 404 Herdr import showing an empty group; adopted Herdr
// terminals listed twice.
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarConfig, type SidebarGroupBy } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildSidebarModel, type SidebarComputerSource, type SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import type { SidebarAgentSource } from "../../packages/ui/src/studio/model/sidebar-forest";
import { parseSidebarHerdr, sidebarAgentsFromNodes, sidebarSplitsFromPaneTabs } from "../../packages/ui/src/studio/model/sidebar-sources";
import { agentRowTerminalTarget, type SidebarRow } from "../../packages/ui/src/studio/model/session-tree";
import { buildInboxModel } from "../../packages/ui/src/studio/model/inbox-model";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const inc = (n: number) => `ti_${String(n).padStart(32, "0")}`;

const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected",
  projects: [{ id: "factory", name: "factory", repo: "matrix-os" }, { id: "matrix-os", name: "matrix-os" }],
  terminals: [
    { id: "tws_f:t1", title: "factory", status: "working", projectId: "factory", cwd: "matrix-os", updatedAt: ago(6), incarnation: inc(1), agent: "claude" },
    { id: "tws_f:t5", title: "reviewer", status: "working", projectId: "factory", cwd: "matrix-os", updatedAt: ago(2), incarnation: inc(5), agent: "codex" },
    { id: "tws_f:t6", title: "bun test", status: "working", projectId: "factory", cwd: "matrix-os", updatedAt: ago(1), incarnation: inc(6), process: "bun" },
    { id: "tws_f:t7", title: "ws9", status: "needs-you", projectId: "factory", cwd: "matrix-os", updatedAt: ago(3), incarnation: inc(7), agent: "claude" },
    { id: "tws_f:t2", title: "matrix-os-2", status: "idle", projectId: "factory", cwd: "matrix-os", updatedAt: ago(30), incarnation: inc(2), process: "zsh" },
    { id: "tws_f:t3", title: "gateway", status: "idle", projectId: "factory", cwd: "matrix-os/packages/gateway", updatedAt: ago(5), incarnation: inc(3), process: "zsh" },
    { id: "tws_f:t8", title: "bun dev", status: "working", projectId: "factory", cwd: "matrix-os/packages/gateway", updatedAt: ago(5), incarnation: inc(8), process: "bun" },
    { id: "tws_f:t9", title: "logs", status: "idle", projectId: "factory", cwd: "matrix-os/packages/gateway", updatedAt: ago(5), incarnation: inc(9), process: "tail" },
    { id: "tws_m:t1", title: "matrix-os", status: "idle", projectId: "matrix-os", cwd: "matrix-os", updatedAt: ago(60), incarnation: inc(11) },
  ],
  splits: [{ id: "tab-1", originTerminalId: "tws_f:t3", panes: [
    { paneId: "pa", terminalId: "tws_f:t3" }, { paneId: "pb", terminalId: "tws_f:t8" }, { paneId: "pc", terminalId: "tws_f:t9" },
  ] }],
};

const node = (nodeId: string, terminal: string, incarnation: string, extra: Partial<SidebarAgentSource> = {}): SidebarAgentSource => ({
  computerId: "computer:main", runtimeSlot: "primary", nodeId, title: nodeId.replace(/^n-/, ""), status: "working", terminalId: terminal, incarnation, harness: "claude", live: true, ...extra,
});
const AGENTS: SidebarAgentSource[] = [
  node("n-factory", "tws_f:t1", inc(1)),
  node("n-reviewer", "tws_f:t5", inc(5), { parentNodeId: "n-factory", harness: "codex" }),
  node("n-bun", "tws_f:t6", inc(6), { parentNodeId: "n-reviewer", harness: "shell" }),
  node("n-ws9", "tws_f:t7", inc(7), { parentNodeId: "n-factory" }),
  node("n-m2", "tws_f:t2", inc(2), { parentNodeId: "n-factory", harness: "shell" }),
];
const SOURCES: SidebarSources = { computers: [MAIN], agents: AGENTS, now: NOW };
// Slice 1b: these tests check nesting, so they turn Then by: Status off (shelves are covered in sidebar-model.test.ts).
const config = (groupBy: SidebarGroupBy): SidebarConfig => ({ ...DEFAULT_SIDEBAR_CONFIG, groupBy, thenBy: "none" });
const SPACE = config("space");

const describeRow = (row: SidebarRow): string => {
  const pad = "  ".repeat(row.depth);
  switch (row.type) {
    case "computer": return `${pad}computer ${row.computer.label}`;
    case "zone": return `${pad}zone ${row.label}`;
    case "group": return `${pad}group ${row.label}${row.count === undefined ? "" : ` ${row.count}`}`;
    case "session": {
      const kind = row.node ? row.node.role : row.split ? "split" : row.pane ? "pane" : "terminal";
      const extra = [row.node?.project ? `· ${row.node.project}` : "", row.split ? `· ${row.split.panes} panes` : "", row.pane?.agentLink ? `→ ${row.pane.agentLink.name}` : "", row.inert ? "(inert)" : ""].filter(Boolean).join(" ");
      return `${pad}${kind} ${row.session.title}${extra ? ` ${extra}` : ""}`;
    }
    case "chat": return `${pad}chat ${row.chat.title}`;
    default: return row.type;
  }
};

afterEach(() => vi.restoreAllMocks());

describe("row seam: agents, subagents and their terminals", () => {
  it("nests subagents and the terminals agents started, with splits holding their panes (Figma 95.1 A)", () => {
    const model = buildSidebarModel(SPACE, SOURCES);
    expect(model.rows.map(describeRow)).toEqual([
      "zone Live",
      "group factory",
      "  agent factory · factory",
      "    subagent reviewer",
      "      terminal bun test",
      "    subagent ws9",
      "    terminal matrix-os-2",
      "  split gateway · 3 panes",
      "    pane gateway",
      "    pane bun dev",
      "    pane logs",
      "group matrix-os",
      "  terminal matrix-os",
    ]);
    const factory = model.rows.find((row) => row.key === "a:computer:main:n-factory");
    expect(factory).toMatchObject({ type: "session", terminalKey: "t:computer:main:tws_f:t1", expanded: true, session: { id: "tws_f:t1", agent: "claude" } });
    expect(model.rows.find((row) => row.key === "p:computer:main:tws_f:t8:pb")).toMatchObject({ session: { id: "tws_f:t8", process: "bun" }, lines: [true] });
    // Tree guides: reviewer has a next sibling, so its child keeps level 1's line.
    expect(model.rows.find((row) => row.key === "t:computer:main:tws_f:t6")).toMatchObject({ lines: [true, true] });
    expect(model.rows.find((row) => row.key === "t:computer:main:tws_f:t2")).toMatchObject({ lines: [true] });
  });

  it("lists every terminal exactly once", () => {
    for (const groupBy of ["space", "computer", "project", "status", "folder"] as const) {
      const model = buildSidebarModel({ ...config(groupBy), thenBy: "status" }, SOURCES);
      const rows = model.rows.filter((row): row is Extract<SidebarRow, { type: "session" }> => row.type === "session" && !row.split);
      const ids = rows.map((row) => row.session.id);
      expect(new Set(ids).size, groupBy).toBe(ids.length);
      expect(new Set(model.rows.map((row) => row.key)).size, groupBy).toBe(model.rows.length);
    }
  });

  it("a different incarnation is a different terminal: shown unlinked, the agent without a terminal", () => {
    const agents = AGENTS.map((agent) => (agent.nodeId === "n-ws9" ? { ...agent, incarnation: inc(99) } : agent));
    const rows = buildSidebarModel(SPACE, { ...SOURCES, agents }).rows.map(describeRow);
    expect(rows).toContain("    subagent ws9 (inert)");
    expect(rows).toContain("  terminal ws9");
  });

  // WS-4: a node whose terminal the computer's list does not hold (a partial list) still opens by its terminal ref on
  // its own computer and runtime slot; the host's lookup reports a stale or missing pane. Inert only without a ref.
  it("an agent whose terminal is not listed opens by its terminal ref; one with no terminal ref stays inert", () => {
    const agents = [
      ...AGENTS,
      node("n-unlisted", "tws_x:t42", inc(42), { runtimeSlot: "second" }),
      node("n-noref", "", inc(43), { terminalId: null }),
    ];
    const rows = buildSidebarModel(SPACE, { ...SOURCES, agents }).rows;
    const unlisted = rows.find((row) => row.key === "a:computer:main:n-unlisted");
    expect(unlisted).toMatchObject({
      type: "session", terminalKey: "t:computer:main:tws_x:t42",
      session: { id: "tws_x:t42", kind: "agent", incarnation: inc(42) }, node: { nodeId: "n-unlisted", runtimeSlot: "second" },
    });
    expect(unlisted && "inert" in unlisted ? unlisted.inert : undefined).toBeUndefined();
    expect(agentRowTerminalTarget(unlisted!)).toEqual({ workspaceId: "tws_x", tabId: "t42", runtimeSlot: "second" });
    expect(rows.find((row) => row.key === "a:computer:main:n-noref")).toMatchObject({ inert: true });
    // The Inbox and the scope pages share the row: it opens there too.
    const inbox = buildInboxModel({ ...SOURCES, agents: agents.map((agent) => (agent.nodeId === "n-unlisted" ? { ...agent, status: "needs-you" as const } : agent)) });
    expect(inbox.sections["needs-you"].items.find((item) => item.title === "unlisted")).toMatchObject({ inert: false, row: { session: { id: "tws_x:t42" } } });
  });

  // Slice 1b: a worker on another computer now joins its swarm (sidebar-model.test.ts "span rules"); in the Computer
  // lens it stays under its own computer as a linked subagent. Another runtime slot on one computer still never adopts.
  it("a subagent on another runtime slot stays at the top; one on another computer sits under its own computer in the Computer lens", () => {
    const build: SidebarComputerSource = {
      id: "computer:build", label: "build-server", kind: "owned", connection: "connected", projects: [],
      terminals: [{ id: "tws_b:t1", title: "deploy-check", status: "working", incarnation: inc(21) }],
    };
    const agents = [
      ...AGENTS,
      node("n-deploy", "tws_b:t1", inc(21), { computerId: "computer:build", parentNodeId: "n-factory" }),
      node("n-other-slot", "tws_m:t1", inc(11), { runtimeSlot: "second", parentNodeId: "n-factory" }),
    ];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const model = buildSidebarModel(config("computer"), { computers: [MAIN, build], agents, now: NOW });
    const rows = model.rows.map(describeRow);
    expect(rows).toContain("  subagent deploy-check");
    expect(model.rows.find((row) => row.key === "a:computer:build:n-deploy")).toMatchObject({ linkTo: { label: "factory", key: "a:computer:main:n-factory" } });
    expect(rows).toContain("  agent matrix-os · matrix-os");
    expect(warn).toHaveBeenCalled();
  });

  it("parent cycles and missing parents fall back to the top, logged once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const agents = [
      node("n-cyc-a", "tws_f:t5", inc(5), { parentNodeId: "n-cyc-b" }),
      node("n-cyc-b", "tws_f:t7", inc(7), { parentNodeId: "n-cyc-a" }),
      node("n-orphan", "tws_m:t1", inc(11), { parentNodeId: "n-gone" }),
    ];
    const sources = { ...SOURCES, agents };
    const rows = buildSidebarModel(config("computer"), sources).rows.map(describeRow);
    expect(rows).toEqual(expect.arrayContaining(["  agent reviewer · factory", "  agent ws9 · factory", "  agent matrix-os · matrix-os"]));
    const calls = warn.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(3);
    buildSidebarModel(config("computer"), sources);
    expect(warn.mock.calls.length).toBe(calls);
  });

  it("an agent whose terminal is a split pane is that pane: a link to the agent, its children under the pane", () => {
    const agents = [...AGENTS, node("n-dev", "tws_f:t8", inc(8)), node("n-dev-child", "tws_m:t1", inc(11), { parentNodeId: "n-dev" })];
    const rows = buildSidebarModel(config("project"), { ...SOURCES, agents }).rows.map(describeRow);
    const split = rows.indexOf("  split gateway · 3 panes");
    expect(rows.slice(split, split + 5)).toEqual([
      "  split gateway · 3 panes",
      "    pane gateway",
      "    pane bun dev → dev",
      "      subagent matrix-os",
      "    pane logs",
    ]);
  });

  it("keeps agents with their subagents in every Group by", () => {
    for (const groupBy of ["space", "computer", "project", "status", "folder"] as const) {
      const rows = buildSidebarModel({ ...config(groupBy), thenBy: "status" }, SOURCES).rows.map(describeRow);
      const at = rows.findIndex((row) => row.trim() === "agent factory · factory");
      expect(at, groupBy).toBeGreaterThanOrEqual(0);
      const depth = rows[at]!.length - rows[at]!.trimStart().length;
      expect(rows[at + 1], groupBy).toBe(`${" ".repeat(depth + 2)}subagent reviewer`);
      expect(rows[at + 2], groupBy).toBe(`${" ".repeat(depth + 4)}terminal bun test`);
    }
  });

  it("collapsing an agent hides its children; a search keeps the path to a match", () => {
    const collapsed = buildSidebarModel(SPACE, SOURCES, { collapsed: { "a:computer:main:n-factory": true } }).rows.map(describeRow);
    expect(collapsed.slice(0, 4)).toEqual(["zone Live", "group factory", "  agent factory · factory", "  split gateway · 3 panes"]);
    const found = buildSidebarModel(SPACE, SOURCES, { filter: "bun test" }).rows.map(describeRow);
    expect(found).toEqual(["zone Live", "group factory", "  agent factory · factory", "    subagent reviewer", "      terminal bun test"]);
  });
});

describe("host source mapping", () => {
  it("sidebarAgentsFromNodes reads the incarnation from the node id and drops archived and removed nodes", () => {
    const base = { computerId: "primary", workspaceId: "tws_f", parentNodeId: null, name: "factory", harness: "claude", agentStatus: "working", exitCode: null, archived: false, lastProgressAt: ago(6) };
    const agents = sidebarAgentsFromNodes("computer:primary", "primary", [
      { ...base, id: `primary:tws_f:t1:${inc(1)}`, tabId: "t1", state: "live" },
      { ...base, id: `primary:tws_f:t2:${inc(2)}`, tabId: "t2", state: "live", archived: true },
      { ...base, id: `primary:tws_f:t3:${inc(3)}`, tabId: "t3", state: "removed" },
      { ...base, id: `primary:tws_f:t4:${inc(4)}`, tabId: "t4", state: "finished", exitCode: 1, agentStatus: null },
    ], NOW);
    expect(agents.map((agent) => [agent.terminalId, agent.incarnation, agent.status, agent.live])).toEqual([
      ["tws_f:t1", inc(1), "working", true],
      ["tws_f:t4", inc(4), "failed", false],
    ]);
    expect(agents[0]).toMatchObject({ computerId: "computer:primary", runtimeSlot: "primary", meta: "6m" });
  });

  it("sidebarSplitsFromPaneTabs lists Electron tabs with two or more panes", () => {
    const leaf = (id: string, terminal: string) => ({ type: "leaf" as const, id, terminal });
    const splits = sidebarSplitsFromPaneTabs({
      solo: { origin: "w:a", tab: { id: "x", root: leaf("l0", "w:a"), focus: "l0", zoom: null } },
      split: { origin: "w:b", tab: { id: "y", root: { type: "split", id: "s", axis: "row", ratio: 0.5, first: leaf("l1", "w:b"), second: leaf("l2", "w:c") }, focus: "l1", zoom: null } },
    });
    expect(splits).toEqual([{ id: "split", originTerminalId: "w:b", panes: [{ paneId: "l1", terminalId: "w:b" }, { paneId: "l2", terminalId: "w:c" }] }]);
  });
});

// WS-1 fixture shape (GET /api/terminal/herdr-import): one session holding two spaces.
const facts = (name: string, agent: string | null = null) => ({ foreground: { name, agent } });
const DISCOVERED = { sessions: [{ session: "default", status: "ready", terminals: [
  { address: "t1", name: "api", title: null, space: { id: "s1", name: "matrix-os" }, tab: { id: "tab1", name: "server" }, cwd: "matrix-os", createdAtMs: null, adopted: false, facts: facts("bun") },
  { address: "t2", name: null, title: "claude", space: { id: "s1", name: "matrix-os" }, tab: { id: "tab2", name: "agents" }, cwd: "matrix-os", createdAtMs: null, adopted: false, facts: facts("claude", "claude") },
  { address: "t3", name: "infra shell", title: null, space: { id: "s2", name: "infra" }, tab: null, cwd: null, createdAtMs: null, adopted: false, facts: facts("zsh") },
  { address: "t4", name: "adopted one", title: null, space: { id: "s2", name: "infra" }, tab: null, cwd: null, createdAtMs: null, adopted: true, facts: {} },
] }] };
const ADOPTED = { workspaces: [
  { id: "tws_main", scope: "main", tabs: [] },
  { id: "tws_h2", scope: "herdr", herdrSession: "default", herdrSpace: { id: "s2", name: "infra" }, tabs: [
    { id: "tt_a", workspaceId: "tws_h2", name: "adopted one", status: "running", incarnation: inc(31), updatedAt: ago(1) },
  ] },
] };

describe("read-only Herdr group", () => {
  const withHerdr = (discovered: unknown, adopted: unknown): SidebarSources => {
    const inventory = parseSidebarHerdr(discovered, adopted);
    return { computers: [{ ...MAIN, splits: [], terminals: [...MAIN.terminals.slice(0, 1), ...inventory.terminals], herdr: inventory.herdr }], now: NOW };
  };

  it("Group by Space: one space group per Herdr session › space (Herdr's order, before project spaces), native tabs inside", () => {
    const sources = withHerdr(DISCOVERED, ADOPTED);
    // Herdr spaces keep Herdr's own tabs and get no status shelves, even with Then by: Status on.
    const model = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space", thenBy: "status" }, sources);
    expect(model.rows.map(describeRow)).toEqual([
      "zone Live",
      "group Herdr · default › matrix-os",
      "  group server 1",
      "    terminal api (inert)",
      "  group agents 1",
      "    terminal claude (inert)",
      // The adopted terminal is listed once (as an openable terminal), not again as discovered.
      "group Herdr · default › infra",
      "  terminal adopted one",
      "  terminal infra shell (inert)",
      "group factory",
      "  group Working 1",
      "    terminal factory",
    ]);
    expect(model.rows.find((row) => row.key === "h:computer:main:default:t2")).toMatchObject({ session: { agent: "claude", process: "claude" } });
    expect(model.rows.find((row) => row.key === "t:computer:main:tws_h2:tt_a")).toMatchObject({ session: { incarnation: inc(31) } });
    expect(model.rows.find((row) => row.type === "group" && row.label === "Herdr · default › infra")).toMatchObject({ scope: { kind: "space", id: "herdr:computer:main:default:s2", computerId: "computer:main" } });
  });

  it("other groupings: one Herdr group per session with a sub-group per space", () => {
    const rows = buildSidebarModel(config("project"), withHerdr(DISCOVERED, ADOPTED)).rows.map(describeRow);
    expect(rows.slice(rows.indexOf("group Herdr · default 4"))).toEqual([
      "group Herdr · default 4",
      "  group matrix-os 2",
      "    group server 1",
      "      terminal api (inert)",
      "    group agents 1",
      "      terminal claude (inert)",
      "  group infra 2",
      "    terminal adopted one",
      "    terminal infra shell (inert)",
    ]);
  });

  it("without adopted workspaces, discovered adopted terminals stay listed (read-only)", () => {
    const rows = buildSidebarModel(config("folder"), withHerdr(DISCOVERED, null)).rows.map(describeRow);
    expect(rows).toContain("    terminal adopted one (inert)");
  });

  it("a 404 Herdr import (null bodies) means no Herdr group and no error", () => {
    const inventory = parseSidebarHerdr(null, null);
    expect(inventory).toEqual({ herdr: null, terminals: [] });
    const model = buildSidebarModel(config("project"), withHerdr(null, null));
    expect(model.rows.some((row) => row.type === "group" && row.group === "herdr")).toBe(false);
  });
});
