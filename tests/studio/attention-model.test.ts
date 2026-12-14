// Attention shelves wired into the sidebar and Inbox models (specs/2781-studio-shell/attention-shelves.md; ENG-756).
// The hosts' sources gain the owner's REAL stored state (studio.attention.get) as lifecycle facts, and buildSidebarModel
// and buildInboxModel place every item with effectiveAttention.
// Faults detected: an item ref built from an id the contract rejects (a 400 on every get); scopes past the cap or with
// bad tags; an archived or snoozed item still in Live; an until-reply snooze that never wakes on a reply; a stored settle
// hiding an item after newer activity; a derived settle (idle 7 days, merged PR) never reported for persistence, or
// reported for an item that already has it stored; archived items still waiting in Needs you; snooze presets resolving
// to the past; Settled/Archive history items that lose their row (cannot be opened) or crash on a closed item.
import { describe, expect, it } from "vitest";
import { attentionItemKey, type AttentionItemRef, type AttentionState } from "@matrix-os/contracts/studio";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarConfig } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildSidebarModel, sidebarComputerSource, type SidebarComputerSource, type SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { buildInboxModel, inboxHistoryItems } from "../../packages/ui/src/studio/model/inbox-model";
import { attentionEntries, withAttention, ATTENTION_ITEMS_CAP } from "../../packages/ui/src/studio/model/attention-items";
import { sidebarAgentsFromNodes } from "../../packages/ui/src/studio/model/sidebar-sources";
import { snoozePresets } from "../../packages/ui/src/studio/model/attention-snooze";
import type { SidebarRow } from "../../packages/ui/src/studio/model/session-tree";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const DAY = 24 * 60;
const ws = (c: string) => `tws_${c.repeat(32)}`;
const tab = (c: string) => `tt_${c.repeat(32)}`;
const inc = (c: string) => `ti_${c.repeat(32)}`;
const tid = (c: string) => `${ws(c)}:${tab(c)}`;

const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
  projects: [{ id: "factory", name: "factory" }],
  terminals: [
    { id: tid("a"), title: "alpha", status: "needs-you", projectId: "factory", incarnation: inc("a"), updatedAt: ago(5) },
    { id: tid("b"), title: "bravo", status: "working", projectId: "factory", updatedAt: ago(5) },
    { id: tid("c"), title: "charlie", status: "done", projectId: "factory", updatedAt: ago(30) },
    { id: tid("d"), title: "delta", status: "done", projectId: "factory", updatedAt: ago(8 * DAY) },
    // A local address (This Mac) is not a canonical tab: it gets no attention ref.
    { id: "local:7", title: "scratch", status: "idle", updatedAt: ago(5) },
  ],
};
const SOURCES: SidebarSources = {
  computers: [MAIN],
  agents: [{ computerId: "computer:main", nodeId: "node-1", title: "coordinator", status: "needs-you", live: true, updatedAt: ago(3) }],
  chats: [{ id: "chat-1", title: "Plan launch", status: "needs-you", updatedAt: ago(2) }, { id: "bad id!", title: "skip me", status: "idle" }],
  now: NOW,
};
const config = { ...DEFAULT_SIDEBAR_CONFIG } as SidebarConfig;

function state(ref: AttentionItemRef, patch: Partial<AttentionState>): AttentionState {
  return {
    item: ref, snoozedAt: null, snoozedUntil: null, snooze: null, settledAt: null, settleReason: null, archivedAt: null,
    scopes: [], revision: 1, updatedAt: ago(1), ...patch,
  };
}
const entries = attentionEntries(SOURCES, { defaultComputerId: "computer:main" });
const refOf = (title: string): AttentionItemRef => {
  const terminal = MAIN.terminals.find((entry) => entry.title === title)!;
  return entries.find((entry) => entry.sidebarKey === `t:computer:main:${terminal.id}`)!.ref;
};
const statesOf = (...list: AttentionState[]) => new Map(list.map((entry) => [attentionItemKey(entry.item), entry]));
const liveTitles = (sources: SidebarSources) => {
  const { rows } = buildStudioSidebarV1(config, sources, STUDIO_SIDEBAR_ALL).browseSessions();
  return rows.flatMap((row: SidebarRow) => (row.type === "session" ? [row.session.title] : row.type === "chat" ? [row.chat.title] : []));
};

describe("attention entries", () => {
  it("builds contract-valid refs and scopes for terminals, agents and chats, skipping ids the contract rejects", () => {
    const byKey = new Map(entries.map((entry) => [entry.sidebarKey, entry]));
    expect(byKey.get(`t:computer:main:${tid("a")}`)).toMatchObject({
      ref: { kind: "terminal", computerId: "computer:main", workspaceId: ws("a"), tabId: tab("a"), incarnation: inc("a") },
      scopes: ["computer:computer:main", "project:factory"],
    });
    expect(byKey.get(`t:computer:main:${tid("b")}`)?.ref).toEqual({ kind: "terminal", computerId: "computer:main", workspaceId: ws("b"), tabId: tab("b") });
    expect(byKey.get("a:computer:main:node-1")?.ref).toEqual({ kind: "agent", computerId: "computer:main", nodeId: "node-1" });
    expect(byKey.get("chat:chat-1")?.ref).toEqual({ kind: "chat", computerId: "computer:main", chatId: "chat-1" });
    expect(byKey.has("t:computer:main:local:7")).toBe(false);
    expect(byKey.has("chat:bad id!")).toBe(false);
    for (const entry of entries) expect(entry.scopes.length).toBeLessThanOrEqual(4);
  });

  it("caps the entries", () => {
    const many: SidebarSources = { computers: [], chats: Array.from({ length: ATTENTION_ITEMS_CAP + 10 }, (_, i) => ({ id: `c${i}`, title: "x", status: "idle" as const })), now: NOW };
    expect(attentionEntries(many, { defaultComputerId: "computer:main" })).toHaveLength(ATTENTION_ITEMS_CAP);
  });

  it("This computer and SSH terminals get native-terminal refs by address (no incarnation: a reused address inherits shelf state)", () => {
    const native: SidebarSources = {
      computers: [
        { id: "local", label: "This Mac", kind: "local", connection: "connected", projects: [], terminals: [{ id: "t7", title: "scratch", status: "idle", incarnation: inc("e") }] },
        { id: "ssh:vps", label: "vps", kind: "ssh", connection: "connected", projects: [], terminals: [{ id: "vps/t3", title: "deploy", status: "needs-you" }, { id: "not an address", title: "bad", status: "idle" }] },
      ],
      now: NOW,
    };
    const byKey = new Map(attentionEntries(native).map((entry) => [entry.sidebarKey, entry]));
    expect(byKey.get("t:local:t7")?.ref).toEqual({ kind: "native-terminal", computerId: "local", address: "t7" });
    expect(byKey.get("t:ssh:vps:vps/t3")?.ref).toEqual({ kind: "native-terminal", computerId: "ssh:vps", address: "vps/t3" });
    expect(byKey.has("t:ssh:vps:not an address")).toBe(false);
  });

  it("chats without any computer get no ref", () => {
    expect(attentionEntries({ computers: [], chats: [{ id: "c1", title: "x", status: "idle" }], now: NOW })).toEqual([]);
  });
});

describe("sidebar model with real attention state", () => {
  it("archived and snoozed items leave Live; a passed snooze comes back", () => {
    const states = statesOf(
      state(refOf("alpha"), { archivedAt: ago(1) }),
      state(refOf("bravo"), { snoozedAt: ago(10), snoozedUntil: new Date(NOW + 3_600_000).toISOString() }),
      state({ kind: "chat", computerId: "computer:main", chatId: "chat-1" }, { snoozedAt: ago(100), snoozedUntil: ago(1) }),
    );
    const titles = liveTitles(withAttention(SOURCES, entries, states));
    expect(titles).not.toContain("alpha");
    expect(titles).not.toContain("bravo");
    expect(titles).toContain("Plan launch");
    expect(titles).toContain("coordinator");
  });

  it("an until-reply snooze wakes on a reply (newer activity on a needs-you item)", () => {
    const quiet = statesOf(state(refOf("alpha"), { snoozedAt: ago(1), snooze: "until-reply" }));
    expect(liveTitles(withAttention(SOURCES, entries, quiet))).not.toContain("alpha");
    const replied = statesOf(state(refOf("alpha"), { snoozedAt: ago(20), snooze: "until-reply" }));
    expect(liveTitles(withAttention(SOURCES, entries, replied))).toContain("alpha");
  });

  it("a terminal with presence wakes an until-reply snooze on its real reply time, not on newer activity", () => {
    const withReply = (lastReplyAt: string | null): SidebarSources => ({
      ...SOURCES, computers: [{ ...MAIN, terminals: MAIN.terminals.map((t) => (t.title === "alpha" ? { ...t, lastReplyAt } : t)) }],
    });
    const snoozed = statesOf(state(refOf("alpha"), { snoozedAt: ago(20), snooze: "until-reply" }));
    // Activity (5m ago) is newer than the snooze, but presence says the agent has not replied: it stays snoozed.
    const quiet = withReply(null);
    expect(liveTitles(withAttention(quiet, attentionEntries(quiet), snoozed))).not.toContain("alpha");
    const stale = withReply(ago(30));
    expect(liveTitles(withAttention(stale, attentionEntries(stale), snoozed))).not.toContain("alpha");
    const replied = withReply(ago(10));
    expect(liveTitles(withAttention(replied, attentionEntries(replied), snoozed))).toContain("alpha");
  });

  it("sidebarComputerSource carries presence's lastReplyAt on each terminal", () => {
    const source = sidebarComputerSource({ id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [], now: NOW,
      sessions: [{ name: tid("a"), title: "alpha" }, { name: tid("b"), title: "bravo" }, { name: tid("c"), title: "charlie" }] },
    (name) => (name === tid("a") ? { agent: "claude", lastReplyAt: ago(4) } : name === tid("b") ? { agent: "codex", lastReplyAt: null } : null));
    expect(source.terminals.map((t) => t.lastReplyAt)).toEqual([ago(4), null, undefined]);
  });

  it("keeps a spawned agent snoozed through activity and wakes it only on a timed newer reply", () => {
    const id = `main:${tid("a")}:${inc("a")}`;
    const ref = { kind: "agent", computerId: "computer:main", nodeId: id } as const;
    const states = statesOf(state(ref, { snoozedAt: ago(10), snooze: "until-reply" }));
    const rows = (lastReplyAt: string | null) => {
      const node = {
        id, computerId: "main", workspaceId: ws("a"), tabId: tab("a"), parentNodeId: null,
        state: "live", name: "alpha", harness: "claude", exitCode: null, archived: false,
        agentStatus: "blocked", lastProgressAt: ago(1), lastReplyAt,
      };
      const agents = sidebarAgentsFromNodes("computer:main", "main", [node], NOW);
      const sources = { computers: [MAIN], agents, now: NOW };
      return buildInboxModel(withAttention(sources, attentionEntries(sources), states), { now: NOW });
    };
    expect(rows(null).sections.snoozed.items.map(item => item.title)).toContain("alpha");
    expect(rows(ago(11)).sections.snoozed.items.map(item => item.title)).toContain("alpha");
    expect(rows(ago(5)).sections["needs-you"].items.map(item => item.title)).toContain("alpha");
  });

  // Fault: an inventory that does not send lastReplyAt (an older gateway) read as "never replied", so an until-reply
  // snooze on that agent never woke. Absent keeps the activity heuristic; only a sent value (null included) replaces it.
  it("an agent whose node carries no lastReplyAt falls back to the activity heuristic", () => {
    const id = `main:${tid("a")}:${inc("a")}`;
    const ref = { kind: "agent", computerId: "computer:main", nodeId: id } as const;
    const states = statesOf(state(ref, { snoozedAt: ago(10), snooze: "until-reply" }));
    const node = {
      id, computerId: "main", workspaceId: ws("a"), tabId: tab("a"), parentNodeId: null,
      state: "live", name: "alpha", harness: "claude", exitCode: null, archived: false,
      agentStatus: "blocked", lastProgressAt: ago(1),
    };
    const agents = sidebarAgentsFromNodes("computer:main", "main", [node], NOW);
    const sources = { computers: [MAIN], agents, now: NOW };
    const model = buildInboxModel(withAttention(sources, attentionEntries(sources), states), { now: NOW });
    expect(model.sections["needs-you"].items.map(item => item.title)).toContain("alpha");
  });

  it("a stored settle hides a done item until newer activity brings it back", () => {
    const settled = statesOf(state(refOf("charlie"), { settledAt: ago(10), settleReason: "visit" }));
    expect(liveTitles(withAttention(SOURCES, entries, settled))).not.toContain("charlie");
    const stale = statesOf(state(refOf("charlie"), { settledAt: ago(60), settleReason: "visit" }));
    expect(liveTitles(withAttention(SOURCES, entries, stale))).toContain("charlie");
  });

  it("reports a derived settle (idle past idleShelfDays) once, and not when it is already stored", () => {
    const model = buildSidebarModel(config, withAttention(SOURCES, entries, new Map()));
    expect(model.settles).toEqual([{ item: refOf("delta"), reason: "idle", activityAt: ago(8 * DAY) }]);
    const stored = statesOf(state(refOf("delta"), { settledAt: ago(1), settleReason: "idle" }));
    expect(buildSidebarModel(config, withAttention(SOURCES, entries, stored)).settles).toEqual([]);
  });

  it("a merged PR settles a done item with reason pr-merged", () => {
    const merged: SidebarSources = { ...SOURCES, computers: [{ ...MAIN, terminals: MAIN.terminals.map((t) => (t.title === "charlie" ? { ...t, pr: { state: "merged" as const } } : t)) }] };
    const model = buildSidebarModel(config, withAttention(merged, attentionEntries(merged, { defaultComputerId: "computer:main" }), new Map()));
    expect(model.settles).toContainEqual({ item: refOf("charlie"), reason: "pr-merged", activityAt: ago(30) });
  });
});

describe("inbox model with real attention state", () => {
  it("archived items leave Needs you; snoozed ones move to Snoozed; settled today lists stored settles", () => {
    const states = statesOf(
      state(refOf("alpha"), { archivedAt: ago(1) }),
      state({ kind: "agent", computerId: "computer:main", nodeId: "node-1" }, { snoozedAt: ago(1), snooze: "until-reply" }),
      state(refOf("charlie"), { settledAt: ago(10), settleReason: "visit" }),
    );
    const model = buildInboxModel(withAttention(SOURCES, entries, states), { now: NOW });
    const titles = (id: "needs-you" | "snoozed" | "settled") => model.sections[id].items.map((item) => item.title);
    expect(titles("needs-you")).toEqual(["Plan launch"]);
    expect(titles("snoozed")).toEqual(["coordinator"]);
    expect(titles("settled")).toEqual(["charlie"]);
    expect(model.sections.snoozed.items[0]!.attentionRef).toEqual({ kind: "agent", computerId: "computer:main", nodeId: "node-1" });
  });

  it("history items keep their row, and a closed item renders inert with a kind label", () => {
    const sources = withAttention(SOURCES, entries, new Map());
    const closed: AttentionItemRef = { kind: "terminal", computerId: "computer:main", workspaceId: ws("e"), tabId: tab("e") };
    const items = inboxHistoryItems(sources, [state(refOf("charlie"), { archivedAt: ago(5) }), state(closed, { archivedAt: ago(9) })], { now: NOW, shelf: "archived" });
    expect(items.map((item) => [item.title, item.inert])).toEqual([["charlie", false], ["Closed terminal", true]]);
    expect(items[0]!.row).toMatchObject({ type: "session", key: `t:computer:main:${tid("c")}` });
    expect(items[1]!.attentionRef).toEqual(closed);
  });
});

describe("snooze presets", () => {
  it("resolve to future local times; Tonight is offered only before 18:00; Until it replies is last", () => {
    const morning = new Date(2026, 11, 10, 9, 30).getTime();
    const presets = snoozePresets(morning);
    expect(presets.map((preset) => preset.label)).toEqual(["1 hour", "Tonight 18:00", "Tomorrow 9:00", "Next week", "Until it replies"]);
    expect(presets[0]!.until).toBe(new Date(morning + 3_600_000).toISOString());
    expect(presets[1]!.until).toBe(new Date(2026, 11, 10, 18, 0).toISOString());
    expect(presets[2]!.until).toBe(new Date(2026, 11, 11, 9, 0).toISOString());
    // Next week: the coming Monday at 9:00 (2026-12-10 is a Thursday).
    expect(presets[3]!.until).toBe(new Date(2026, 11, 14, 9, 0).toISOString());
    expect(presets[4]!.until).toBe("until-reply");
    const evening = new Date(2026, 11, 10, 19, 0).getTime();
    expect(snoozePresets(evening).map((preset) => preset.label)).not.toContain("Tonight 18:00");
  });
});
