// Studio groups list each item once, order siblings by attention and activity,
// and keep quiet older items under their own group. Exercise the original
// scope, split, agent parent, pinned item and row-cap contracts as well.
import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, sidebarZones, type SidebarConfig, type SidebarModelConfig } from "../../packages/ui/src/studio/model/sidebar-config";
import {
  buildSidebarModel, sidebarComputerFromTree, sidebarComputerSource, type SidebarChatSource, type SidebarComputerSource, type SidebarSources,
} from "../../packages/ui/src/studio/model/sidebar-model";
import { SIDEBAR_STATUS_SHELVES, sidebarStatusShelf } from "../../packages/ui/src/studio/model/sidebar-shelves";
import type { SidebarAgentSource } from "../../packages/ui/src/studio/model/sidebar-forest";
import type { SidebarRow } from "../../packages/ui/src/studio/model/session-tree";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const DAY = 24 * 60;

const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
  projects: [{ id: "factory", name: "factory", repo: "matrix-os" }, { id: "matrix-os", name: "matrix-os", branch: "main" }],
  terminals: [
    { id: "tws_f:t1", title: "factory", status: "working", projectId: "factory", cwd: "matrix-os", updatedAt: ago(6), agent: "claude" },
    { id: "tws_f:t2", title: "matrix-os-2", status: "idle", projectId: "factory", cwd: "matrix-os", updatedAt: ago(30) },
    { id: "tws_f:t3", title: "gateway", status: "working", projectId: "factory", cwd: "matrix-os/packages/gateway", updatedAt: ago(5) },
    { id: "tws_f:t4", title: "old-factory", status: "idle", projectId: "factory", cwd: "matrix-os", updatedAt: ago(4 * DAY) },
    { id: "tws_m:t1", title: "matrix-os", status: "idle", projectId: "matrix-os", cwd: "matrix-os", updatedAt: ago(60) },
    { id: "main:t9", title: "scratch", status: "idle", updatedAt: ago(5 * DAY) },
  ],
};
const BUILD: SidebarComputerSource = {
  id: "computer:build", label: "build", kind: "owned", connection: "connected",
  projects: [{ id: "deploy", name: "deploy", repo: "matrix-os-site" }],
  terminals: [
    { id: "tws_d:t1", title: "vercel-deploy", status: "working", projectId: "deploy", cwd: "matrix-os-site", updatedAt: ago(12) },
    { id: "tws_d:t2", title: "deploy", status: "failed", meta: "exit 1", projectId: "deploy", cwd: "matrix-os-site", updatedAt: ago(12) },
  ],
};
const CHATS: SidebarChatSource[] = [
  { id: "c1", title: "Plan launch week", status: "working" },
  { id: "c2", title: "Research: OSC status", status: "done" },
];
const SOURCES: SidebarSources = { computers: [MAIN, BUILD], chats: CHATS, now: NOW };

// The defaults (idleShelfDays 7): fid-shell retired the Idle 3d+ zone (t14m), so no pin is needed any more.
const config = (patch: Partial<SidebarModelConfig> = {}): SidebarConfig => ({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "space", thenBy: "status", ...patch } as SidebarConfig);
const describeRow = (row: SidebarRow): string => {
  const pad = "  ".repeat(row.depth);
  switch (row.type) {
    case "zone": return `${pad}zone ${row.label}${row.expanded ? "" : " (collapsed)"}`;
    case "computer": return `${pad}computer ${row.computer.label}${row.meta ? ` · ${row.meta}` : ""}${row.dimmed ? " (dimmed)" : ""}${row.expanded ? "" : " (collapsed)"}`;
    case "group": {
      const kind = row.group === "shelf" ? "shelf" : row.group === "worktree" ? "worktree" : "group";
      return `${pad}${kind} ${row.label}${row.count !== undefined && kind !== "group" ? ` ${row.count}` : ""}${row.meta ? ` · ${row.meta}` : ""}${row.collapsible && !row.expanded ? " (collapsed)" : ""}`;
    }
    case "session": {
      const tags = [row.computerChip ? `[${row.computerChip}]` : "", row.extraSpaces ? `+${row.extraSpaces}` : "", row.linkTo ? `↳ ${row.linkTo.label}` : "", row.failed ? "(failed)" : "", row.offline ? "(offline)" : ""].filter(Boolean).join(" ");
      return `${pad}${row.node ? row.node.role : "terminal"} ${row.session.title}${tags ? ` ${tags}` : ""}`;
    }
    case "chat": return `${pad}chat ${row.chat.title}${row.failed ? " (failed)" : ""}`;
    case "scope": return `${pad}scope ${row.label} ${row.kindLabel}`;
    case "more": return `${pad}more ${row.expanded ? "less" : `+${row.hidden}`}`;
    case "show-all": return `${pad}show-all ${row.total}`;
    default: return row.type;
  }
};
const rowsOf = (cfg: SidebarConfig, sources: SidebarSources = SOURCES, state = {}) => buildSidebarModel(cfg, sources, state).rows;
const lines = (cfg: SidebarConfig, sources: SidebarSources = SOURCES, state = {}) => rowsOf(cfg, sources, state).map(describeRow);

it("orders each group by attention and recency, then keeps only eligible quiet items under Older", () => {
  const sources: SidebarSources = { now: NOW, computers: [{ ...MAIN, terminals: [
    { id: "idle-old", title: "Older shell", status: "idle", updatedAt: ago(8 * DAY) },
    { id: "working-old", title: "Older running", status: "working", updatedAt: ago(14 * DAY) },
    { id: "unknown", title: "Unknown time", status: "idle" },
    { id: "done-recent", title: "Recent result", status: "done", updatedAt: ago(1) },
    { id: "working-new", title: "Recent running", status: "working", updatedAt: ago(2) },
    { id: "needs-you", title: "Approval requested", status: "needs-you", updatedAt: ago(30) },
    { id: "settled-old", title: "Idle-settled", status: "done", updatedAt: ago(10 * DAY), lifecycle: { settledAt: ago(DAY), settleReason: "idle" } },
    { id: "done-pr", title: "Merged PR", status: "done", updatedAt: ago(12 * DAY), pr: { state: "merged" } },
    { id: "manual-old", title: "Manually settled", status: "idle", updatedAt: ago(12 * DAY), lifecycle: { settledAt: ago(DAY), settleReason: "manual" } },
    { id: "archived", title: "Archived", status: "idle", updatedAt: ago(12 * DAY), lifecycle: { archivedAt: ago(DAY) } },
    { id: "snoozed", title: "Snoozed", status: "idle", updatedAt: ago(12 * DAY), lifecycle: { snoozedUntil: new Date(NOW + 60_000).toISOString() } },
  ] }, { ...BUILD, terminals: [{ id: "same-age", title: "Build older shell", status: "idle", updatedAt: ago(8 * DAY) }] }] };
  const cfg = config({ groupBy: "computer", thenBy: "status", idleShelfDays: 7 });
  const closed = rowsOf(cfg, sources);
  expect(closed.filter((row) => row.type === "session").map((row) => row.session.id)).toEqual([
    "needs-you", "working-new", "working-old", "done-recent", "unknown",
  ]);
  expect(closed.some((row) => row.type === "group" && row.group === "shelf")).toBe(false);
  const footers = closed.filter((row) => row.type === "group" && row.label.startsWith("Older · "));
  expect(footers.map((row) => row.type === "group" && [row.label, row.expanded])).toEqual([["Older · 2", false], ["Older · 1", false]]);
  const open = rowsOf(cfg, sources, { collapsed: { [footers[0]!.key]: true } });
  expect(open.filter((row) => row.type === "session").map((row) => row.session.id)).toEqual([
    "needs-you", "working-new", "working-old", "done-recent", "unknown", "idle-old", "settled-old",
  ]);
  expect(rowsOf(cfg, sources, { filter: "build older shell" }).some((row) => row.type === "session" && row.session.id === "same-age")).toBe(true);
});

it("keeps quiet trees current when a child is recent or unknown or the shelf age grows", () => {
  const lifecycle = { settledAt: ago(DAY), settleReason: "idle" as const };
  const sources: SidebarSources = { now: NOW, computers: [{ ...MAIN, terminals: [
    { id: "parent-recent", title: "Parent with recent child", status: "done", updatedAt: ago(8 * DAY), lifecycle },
    { id: "recent", title: "Recent child", status: "done", updatedAt: ago(DAY), parentTerminalId: "parent-recent" },
    { id: "parent-unknown", title: "Parent with unknown child", status: "done", updatedAt: ago(8 * DAY) },
    { id: "unknown-child", title: "Unknown child", status: "done", parentTerminalId: "parent-unknown" },
    { id: "settled", title: "Quiet result", status: "done", updatedAt: ago(8 * DAY), lifecycle },
    { id: "settled-manually", title: "Manual result", status: "done", updatedAt: ago(8 * DAY), lifecycle: { ...lifecycle, settleReason: "manual" } },
  ] }] };
  const currentIds = (idleShelfDays: number) => rowsOf(config({ groupBy: "computer", idleShelfDays }), sources)
    .flatMap((row) => row.type === "session" ? [row.session.id] : []);
  expect(currentIds(7)).toEqual(["parent-recent", "recent", "parent-unknown", "unknown-child"]);
  expect(currentIds(10)).toEqual(["parent-recent", "recent", "parent-unknown", "unknown-child", "settled"]);
});

it("keeps a merged PR excluded even when it follows idle settlement at the same activity time", () => {
  const lifecycle = { settledAt: ago(DAY), settleReason: "idle" as const };
  const cfg = config({ groupBy: "computer" });
  const terminal = { id: "quiet", title: "Result", status: "done" as const, updatedAt: ago(8 * DAY), lifecycle };
  const rows = (patch: Partial<typeof terminal> & { pr?: { state: "merged" } }) => rowsOf(cfg,
    { now: NOW, computers: [{ ...MAIN, terminals: [{ ...terminal, ...patch }] }] });
  expect(rows({}).some((row) => row.type === "group" && row.group === "older")).toBe(true);
  const merged = rows({ pr: { state: "merged" } });
  expect(merged.some((row) => row.type === "group" && row.group === "older")).toBe(false);
  expect(merged.some((row) => row.type === "session")).toBe(false);
});

it("keeps a legacy manual settlement when a quiet child has newer activity", () => {
  const sources: SidebarSources = { now: NOW, computers: [{ ...MAIN, terminals: [
    { id: "manually-settled", title: "Settled", status: "done", updatedAt: ago(8 * DAY), lifecycle: { settledAt: ago(2 * DAY) } },
    { id: "recent-child", title: "Child", status: "done", updatedAt: ago(DAY), parentTerminalId: "manually-settled" },
  ] }] };
  expect(rowsOf(config({ groupBy: "computer" }), sources).some((row) => row.type === "session")).toBe(false);
});

describe("sidebar lenses", () => {
  it("Space keeps project spaces and Unsorted in one list without status subheaders", () => {
    expect(lines(config())).toEqual([
      "zone Live",
      "group factory",
      "  terminal gateway",
      "  terminal factory",
      "  terminal matrix-os-2",
      "  terminal old-factory",
      "group matrix-os",
      "  terminal matrix-os",
      "group deploy",
      "  terminal deploy (failed)",
      "  terminal vercel-deploy",
      "group Unsorted",
      "  chat Plan launch week",
      "  terminal scratch",
      "  chat Research: OSC status",
    ]);
  });

  it("a stored Then by Status choice and collapse key keep the same flat groups", () => {
    const rows = rowsOf(config(), SOURCES, { collapsed: { "g:space:proj:factory|working": true } });
    expect(rows.some((row) => row.type === "group" && row.group === "shelf")).toBe(false);
    expect(rows).toEqual(rowsOf(config({ thenBy: "none" })));
  });

  it("Project groups projects across computers and puts Unsorted at the end", () => {
    const rows = lines(config({ groupBy: "project" }));
    expect(rows.slice(0, 4)).toEqual(["zone Live", "group factory", "  terminal gateway", "  terminal factory"]);
    expect(rows.slice(-7)).toEqual([
      "group deploy", "  terminal deploy (failed)", "  terminal vercel-deploy", "group Unsorted", "  chat Plan launch week", "  terminal scratch", "  chat Research: OSC status",
    ]);
  });

  it("Computer shows one group per computer and a separate Chats group", () => {
    expect(lines(config({ groupBy: "computer" }))).toEqual([
      "zone Live",
      "computer Main",
      "  terminal gateway",
      "  terminal factory",
      "  terminal matrix-os-2",
      "  terminal matrix-os",
      "  terminal old-factory",
      "  terminal scratch",
      "computer build",
      "  terminal deploy (failed)",
      "  terminal vercel-deploy",
      "group Chats · no computer",
      "  chat Plan launch week",
      "  chat Research: OSC status",
    ]);
  });

  it("Status uses status as the primary groups and keeps activity order inside them", () => {
    expect(lines(config({ groupBy: "status" }))).toEqual([
      "zone Live",
      "group Needs you",
      "  terminal deploy (failed)",
      "group Working",
      "  terminal gateway [Main]",
      "  terminal factory [Main]",
      "  terminal vercel-deploy [build]",
      "  chat Plan launch week",
      "group Idle",
      "  terminal matrix-os-2",
      "  terminal matrix-os",
      "  terminal old-factory",
      "  terminal scratch",
      "group Done",
      "  chat Research: OSC status",
    ]);
    expect(lines(config({ groupBy: "status", thenBy: "folder" }))).toEqual(lines(config({ groupBy: "status" })));
    expect(SIDEBAR_STATUS_SHELVES.map((shelf) => shelf.label)).toEqual(["Needs you", "Review", "Working", "Idle", "Done"]);
  });

  it("Folder (config alias, Hamed 14:4x): reads as the Project lens", () => {
    expect(lines(config({ groupBy: "folder", thenBy: "none" }))).toEqual(lines(config({ groupBy: "project", thenBy: "none" })));
  });

  it("every lens lists each item once, with unique keys, and group headers carry no count and a ↗ scope", () => {
    for (const groupBy of ["space", "project", "computer", "status", "folder"] as const) {
      for (const thenBy of ["status", "folder", "none"] as const) {
        const rows = rowsOf(config({ groupBy, thenBy }));
        expect(new Set(rows.map((row) => row.key)).size, `${groupBy}/${thenBy}`).toBe(rows.length);
        const items = rows.filter((row) => row.type === "session" || row.type === "chat").map((row) => row.key);
        expect(items.length, `${groupBy}/${thenBy}`).toBe(10);
        for (const row of rows) {
          if (row.type === "group" && row.depth === 0) {
            expect(row.count, `${groupBy} ${row.label}`).toBeUndefined();
            expect(row.scope, `${groupBy} ${row.label}`).toBeDefined();
          }
        }
      }
    }
  });

  it("maps statuses to shelves with one function: failed folds into Needs you with a flag", () => {
    expect(sidebarStatusShelf("failed")).toEqual({ shelf: "needs-you", failed: true });
    expect(sidebarStatusShelf("needs-you")).toEqual({ shelf: "needs-you", failed: false });
    expect(sidebarStatusShelf("working").shelf).toBe("working");
    expect(sidebarStatusShelf("offline").shelf).toBe("idle");
    expect(sidebarStatusShelf("done").shelf).toBe("done");
    const deploy = rowsOf(config()).find((row) => row.key === "t:computer:build:tws_d:t2");
    expect(deploy).toMatchObject({ failed: true });
  });

  it("rows move forward as their attention changes", () => {
    const changed: SidebarComputerSource = { ...BUILD, terminals: BUILD.terminals.map((t) => (t.id === "tws_d:t1" ? { ...t, status: "needs-you" as const } : t)) };
    const rows = lines(config(), { ...SOURCES, computers: [MAIN, changed] });
    const at = rows.indexOf("group deploy");
    expect(rows.slice(at, at + 3)).toEqual(["group deploy", "  terminal vercel-deploy", "  terminal deploy (failed)"]);
  });
});

describe("zones", () => {
  // The trailing "Idle 3d+" expectation went with the retired zone; the list now ends in Live.
  it("Pinned holds pinned scopes and items; a pinned item leaves Live", () => {
    const cfg = config({ pins: [{ kind: "project", id: "matrix-os" }, { kind: "terminal", id: "t:computer:build:tws_d:t2" }, { kind: "terminal", id: "chat:c2" }, { kind: "computer", id: "computer:gone" }] });
    const rows = lines(cfg);
    expect(rows.slice(0, 5)).toEqual(["zone Pinned", "  scope matrix-os project", "  terminal deploy (failed)", "  chat Research: OSC status", "zone Live"]);
    expect(rows.filter((row) => row.includes("terminal deploy"))).toHaveLength(1);
    expect(rows.filter((row) => row.includes("Research"))).toHaveLength(1);
    expect(rows.filter((row) => row.startsWith("zone"))).toEqual(["zone Pinned", "zone Live"]);
    const pinnedScope = rowsOf(cfg).find((row) => row.type === "scope");
    expect(pinnedScope).toMatchObject({ key: "pin:project:matrix-os", scope: { kind: "project", id: "matrix-os" } });
  });

  // Zones are Pinned and Live only: a persisted `idle` section (the contract default still lists it) is skipped.
  it("a collapsed zone hides its rows; zones follow config sections; slice 1 section ids and `idle` map to Pinned and Live", () => {
    expect(lines(config(), SOURCES, { collapsed: { "z:live": true } })).toEqual(["zone Live (collapsed)"]);
    expect(sidebarZones({ sections: [{ kind: "spaces" }, { kind: "scoped-list" }, { kind: "chats" }] })).toEqual([
      { zone: "pinned", collapsed: false }, { zone: "live", collapsed: false },
    ]);
    expect(sidebarZones({ sections: [{ kind: "idle", collapsed: false }, { kind: "chats" }] })).toEqual([{ zone: "live", collapsed: false }]);
    expect(sidebarZones({ sections: [{ kind: "pinned" }, { kind: "live" }, { kind: "idle" }] })).toEqual([{ zone: "pinned", collapsed: false }, { zone: "live", collapsed: false }]);
  });

  it("an old working terminal stays in its group above Older", () => {
    const stale: SidebarComputerSource = { ...MAIN, terminals: [{ id: "w:busy", title: "busy", status: "working", projectId: "factory", updatedAt: ago(10 * DAY) }] };
    expect(lines(config(), { computers: [stale], now: NOW })).toEqual(["zone Live", "group factory", "  terminal busy"]);
  });

  // t14m: one setting (idleShelfDays, default 7) decides auto-settle via effectiveAttention (no stored state yet).
  it("Older follows idleShelfDays while merged PRs stay shelved", () => {
    const main: SidebarComputerSource = {
      ...MAIN, terminals: [
        { id: "w:old-done", title: "old-done", status: "done", projectId: "factory", updatedAt: ago(8 * DAY) },
        { id: "w:new-done", title: "new-done", status: "done", projectId: "factory", updatedAt: ago(2 * DAY) },
        { id: "w:merged", title: "merged", status: "done", projectId: "factory", updatedAt: ago(5), pr: { state: "merged" } },
        { id: "w:old-idle", title: "old-idle", status: "idle", projectId: "factory", updatedAt: ago(20 * DAY) },
      ],
    };
    expect(lines(config(), { computers: [main], now: NOW })).toEqual([
      "zone Live", "group factory", "  terminal new-done", "  group Older · 2 (collapsed)",
    ]);
    // A shorter setting moves quiet rows under Older sooner. Pins stay visible.
    expect(lines(config({ idleShelfDays: 1 }), { computers: [main], now: NOW })).toContain("  group Older · 3 (collapsed)");
    expect(lines(config({ pins: [{ kind: "terminal", id: "t:computer:main:w:old-done" }] }), { computers: [main], now: NOW })).toContain("  terminal old-done");
  });

  // ui-review: a collapsed header says what it hides in its accessible name (no visible badge, per 14:3x).
  it("a collapsed group and a collapsed agent carry their roll-up", () => {
    const rows = rowsOf(config(), SOURCES, { collapsed: { "g:space:proj:deploy": true, "g:space:proj:factory": true } });
    expect(rows.find((row) => row.key === "g:space:proj:deploy")).toMatchObject({ expanded: false, rollup: "1 failed, 1 working" });
    expect(rows.find((row) => row.key === "g:space:proj:factory")).toMatchObject({ rollup: "2 working, 2 idle" });
    expect(rows.find((row) => row.key === "g:space:proj:matrix-os")).not.toHaveProperty("rollup");
  });

  it("search keeps groups whose name matches and filters items elsewhere", () => {
    expect(lines(config({ thenBy: "none" }), SOURCES, { filter: "deploy" })).toEqual(["zone Live", "group deploy", "  terminal deploy (failed)", "  terminal vercel-deploy"]);
  });

  it("caps at 10,000 rows with a cap row", () => {
    const many: SidebarComputerSource = { ...MAIN, projects: [], terminals: Array.from({ length: 10_001 }, (_, i) => ({ id: `w:t${i}`, title: `t${i}`, status: "idle" as const })) };
    const rows = rowsOf(config({ thenBy: "none" }), { computers: [many], now: NOW });
    expect(rows).toHaveLength(10_001);
    expect(rows.at(-1)).toMatchObject({ type: "cap", shown: 10_000 });
  });
});

describe("span rules", () => {
  it("computer chips appear only when a group spans 2+ computers, with an 'N computers' meta", () => {
    const other: SidebarComputerSource = { ...BUILD, projects: [{ id: "p-mos", name: "matrix-os" }], terminals: [{ id: "w:x", title: "ci", status: "idle", projectId: "p-mos", updatedAt: ago(1) }] };
    const rows = lines(config({ groupBy: "project", thenBy: "none" }), { computers: [MAIN, other], now: NOW });
    const at = rows.indexOf("group matrix-os · 2 computers");
    expect(rows.slice(at, at + 3)).toEqual(["group matrix-os · 2 computers", "  terminal ci [build]", "  terminal matrix-os [Main]"]);
    expect(rows).toContain("  terminal factory");
  });

  const inc = (n: number) => `ti_${String(n).padStart(32, "0")}`;
  const SWARM_MAIN: SidebarComputerSource = { ...MAIN, terminals: [{ id: "tws_f:t1", title: "reconnect-fix", status: "working", projectId: "factory", updatedAt: ago(1), incarnation: inc(1) }] };
  const SWARM_BUILD: SidebarComputerSource = { ...BUILD, projects: [], terminals: [{ id: "tws_b:t1", title: "worker-1", status: "needs-you", updatedAt: ago(1), incarnation: inc(2) }] };
  const AGENTS: SidebarAgentSource[] = [
    { computerId: "computer:main", runtimeSlot: "primary", nodeId: "n-fix", title: "reconnect-fix", status: "working", terminalId: "tws_f:t1", incarnation: inc(1), harness: "claude", live: true },
    { computerId: "computer:build", runtimeSlot: "build", nodeId: "n-w1", parentNodeId: "n-fix", title: "worker-1", status: "needs-you", terminalId: "tws_b:t1", incarnation: inc(2), harness: "codex", live: true },
  ];

  it("a swarm across computers stays nested under its coordinator, each row with its chip (Space lens)", () => {
    const rows = lines(config(), { computers: [SWARM_MAIN, SWARM_BUILD], agents: AGENTS, now: NOW });
    expect(rows).toEqual([
      "zone Live",
      "group factory · 2 computers",
      "  agent reconnect-fix [Main]",
      "    subagent worker-1 [build]",
    ]);
    const collapsed = rowsOf(config(), { computers: [SWARM_MAIN, SWARM_BUILD], agents: AGENTS, now: NOW }, { collapsed: { "a:computer:main:n-fix": true } });
    expect(collapsed.find((row) => row.key === "a:computer:main:n-fix")).toMatchObject({ expanded: false, rollup: "1 needs you" });
  });

  it("in the Computer lens a worker sits under its own computer with ↳ back to its coordinator", () => {
    const rows = lines(config({ groupBy: "computer", thenBy: "none" }), { computers: [SWARM_MAIN, SWARM_BUILD], agents: AGENTS, now: NOW });
    expect(rows).toEqual(["zone Live", "computer Main", "  agent reconnect-fix", "computer build", "  subagent worker-1 ↳ reconnect-fix"]);
    const worker = rowsOf(config({ groupBy: "computer" }), { computers: [SWARM_MAIN, SWARM_BUILD], agents: AGENTS, now: NOW }).find((row) => row.key === "a:computer:build:n-w1");
    expect(worker).toMatchObject({ linkTo: { label: "reconnect-fix", key: "a:computer:main:n-fix" } });
  });

  it("an item in several spaces shows once, under its first space, with +N", () => {
    const main: SidebarComputerSource = {
      ...MAIN, spaces: [{ id: "u1", name: "Reviews", color: "pink" }, { id: "u2", name: "Support" }],
      terminals: [{ id: "tws_f:t7", title: "review", status: "idle", projectId: "factory", spaceIds: ["u1", "u2"], updatedAt: ago(1) }],
    };
    const rows = lines(config({ thenBy: "none" }), { computers: [main], now: NOW });
    expect(rows).toEqual(["zone Live", "group Reviews", "  terminal review +2"]);
  });

  it("items with no project or space go to Unsorted at the bottom", () => {
    const rows = lines(config({ thenBy: "none" }), { computers: [{ ...MAIN, terminals: [...MAIN.terminals, { id: "main:t8", title: "loose", status: "working", updatedAt: ago(1) }] }], now: NOW });
    // The Idle zone is retired, so Unsorted ends the list and also holds the old idle scratch terminal.
    expect(rows.slice(-3)).toEqual(["group Unsorted", "  terminal loose", "  terminal scratch"]);
  });

  it("two checkouts of a project on one computer get a worktree sub-group", () => {
    const main: SidebarComputerSource = {
      ...MAIN, terminals: [
        { id: "a:1", title: "main-shell", status: "idle", projectId: "factory", updatedAt: ago(1) },
        { id: "b:1", title: "fix-ui", status: "idle", projectId: "factory", checkout: "fix-ui", updatedAt: ago(1) },
      ],
    };
    expect(lines(config({ thenBy: "none" }), { computers: [main], now: NOW })).toEqual(["zone Live", "group factory", "  terminal main-shell", "  worktree fix-ui 1", "    terminal fix-ui"]);
    const tree = sidebarComputerFromTree({ id: "ssh:box", label: "box", kind: "ssh", connection: "connected", projects: [
      { id: "site", name: "site", sessions: [{ id: "s1", title: "s1", kind: "terminal", status: "idle" }], workspaces: [{ id: "wt", name: "wt-a", sessions: [{ id: "s2", title: "s2", kind: "terminal", status: "idle" }] }] },
    ] });
    expect(tree.terminals.map((t) => [t.id, t.checkout ?? null])).toEqual([["s1", null], ["s2", "wt-a"]]);
  });

  it("an offline computer's group stays, dimmed, with its last-seen time and no shelves; its rows are dimmed", () => {
    const kiki: SidebarComputerSource = { id: "computer:kiki", label: "kiki-staging", kind: "owned", connection: "offline", lastSeen: ago(3 * DAY), projects: [], terminals: [{ id: "k:1", title: "kiki deploy", status: "idle", updatedAt: ago(1) }] };
    const empty: SidebarComputerSource = { ...kiki, id: "computer:empty", label: "empty", terminals: [], lastSeen: null, meta: "3d ago" };
    const rows = lines(config({ groupBy: "computer" }), { computers: [kiki, empty], now: NOW });
    expect(rows).toEqual(["zone Live", "computer kiki-staging · seen 3d ago (dimmed)", "  terminal kiki deploy (offline)", "computer empty · 3d ago (dimmed)"]);
  });
});

describe("many chats", () => {
  const chats = (n: number, status: SidebarChatSource["status"], minutes: number, prefix = "c"): SidebarChatSource[] =>
    Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, title: `${prefix}${i}`, status, projectId: "factory", updatedAt: ago(minutes + i) }));
  const sources = (list: SidebarChatSource[]): SidebarSources => ({ computers: [{ ...MAIN, terminals: [] }], chats: list, now: NOW });

  it("Quiet chats preview six per group and keep Show more above Older", () => {
    const list = [...chats(9, "done", 10), ...chats(2, "working", 1, "w"), ...chats(1, "done", 8 * DAY, "old")];
    const rows = lines(config(), sources(list));
    expect(rows).toEqual([
      "zone Live", "group factory",
      "  chat w0", "  chat w1",
      "  chat c0", "  chat c1", "  chat c2", "  chat c3", "  chat c4", "  chat c5", "  more +3",
      "  group Older · 1 (collapsed)",
    ]);
    const more = rowsOf(config(), sources(list)).find((row) => row.type === "more")!;
    expect(more.key).toBe("more:g:space:proj:factory");
    const open = rowsOf(config(), sources(list), { collapsed: { [more.key]: true } });
    expect(open.map(describeRow).slice(-6)).toEqual(["  chat c6", "  chat c7", "  chat c8", "  more less", "  show-all 12", "  group Older · 1 (collapsed)"]);
    expect(open.find((row) => row.type === "show-all")).toMatchObject({ type: "show-all", scope: { scopeKind: "space", scopeId: "proj:factory" } });
  });

  it("older quiet chats collapse while running and pinned chats stay visible", () => {
    const list = [
      { id: "old", title: "old done", status: "done" as const, updatedAt: ago(8 * DAY) },
      { id: "oldrun", title: "old running", status: "working" as const, updatedAt: ago(8 * DAY) },
      { id: "oldpin", title: "old pinned", status: "done" as const, updatedAt: ago(30 * DAY) },
    ];
    const rows = lines(config({ pins: [{ kind: "terminal", id: "chat:oldpin" }], thenBy: "none" }), { computers: [{ ...MAIN, terminals: [] }], chats: list, now: NOW });
    expect(rows).toEqual(["zone Pinned", "  chat old pinned", "zone Live", "group Unsorted", "  chat old running", "  group Older · 1 (collapsed)"]);
  });
});

describe("adapters", () => {
  it("sidebarComputerSource reads host session summaries (project by id or slug, title with agent, cwd)", () => {
    const source = sidebarComputerSource({
      id: "computer:main", label: "Main computer", kind: "matrix", connection: "connected", now: NOW,
      projects: [{ id: "uuid-1", slug: "factory", name: "factory", defaultBranch: "main" }, { slug: "old", name: "old", archivedAt: ago(1) }],
      sessions: [
        { name: "tws_f:t1", title: "factory", projectId: "uuid-1", agent: "claude", cwd: "matrix-os", updatedAt: ago(6), visualStatus: "running" },
        { name: "main:t2", status: "exited" },
      ],
    });
    expect(source.projects).toEqual([{ id: "factory", name: "factory", branch: "main" }]);
    expect(source.terminals).toEqual([
      expect.objectContaining({ id: "tws_f:t1", title: "factory · claude", projectId: "factory", cwd: "matrix-os", status: "working", meta: "6m", agent: "claude" }),
      expect.objectContaining({ id: "main:t2", title: "main:t2", projectId: null, status: "done" }),
    ]);
  });

  it("sidebarComputerFromTree keeps another computer's project grouping", () => {
    const source = sidebarComputerFromTree({
      id: "ssh:box", label: "box", kind: "ssh", connection: "connected",
      projects: [
        { id: "site", name: "site", meta: "main", sessions: [{ id: "a", title: "a", kind: "terminal", status: "idle" }] },
        { id: "__loose__", name: "Terminals", loose: true, sessions: [{ id: "b", title: "b", kind: "terminal", status: "idle" }] },
      ],
    });
    expect(source.projects).toEqual([{ id: "site", name: "site", branch: "main" }]);
    expect(source.terminals.map((t) => [t.id, t.projectId])).toEqual([["a", "site"], ["b", null]]);
  });
});
