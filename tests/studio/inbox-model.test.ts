// Sidebar slice 1c (Figma 97.9 `3620:2` Home · Inbox; Hamed 14:3x UX research): buildInboxModel turns the SAME sources
// the sidebar renders into the cross-computer Inbox: Needs you (failed folded in, flagged), Review (open PR), Snoozed,
// Settled today and Archive, with counts, the subline facts and a computer filter.
// Faults detected: a waiting item missing or listed twice (a split and its pane, an agent and its terminal); failed items
// not flagged or sorted before needs-you; the newest waiting item first instead of the oldest; an open PR that needs you
// shown in Review instead of Needs you; snoozed items still in Needs you; done items without a settle time in Settled
// today; the computer filter leaking other computers' items (or chats with no computer); computer chips on a
// one-computer list; the cap not holding or hiding the true total; the sidebar badge following the filter; an item's
// subline showing its age (QA d8f13809f0: a failed chat read "16h") instead of its context or failure reason.
import { describe, expect, it } from "vitest";
import { buildInboxModel, inboxItemSubline, INBOX_LIMIT, INBOX_TABS } from "../../packages/ui/src/studio/model/inbox-model";
import { buildSidebarModel, sidebarComputerSource, type SidebarChatSource, type SidebarComputerSource, type SidebarSources } from "../../packages/ui/src/studio/model/sidebar-model";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import type { SidebarAgentSource } from "../../packages/ui/src/studio/model/sidebar-forest";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const MAIN: SidebarComputerSource = {
  id: "computer:main", label: "Main", kind: "matrix", connection: "connected",
  projects: [{ id: "matrix-os", name: "matrix-os" }],
  terminals: [
    { id: "w:t1", title: "fix-flaky", status: "needs-you", projectId: "matrix-os", updatedAt: ago(4) },
    { id: "w:t2", title: "old-wait", status: "needs-you", projectId: "matrix-os", updatedAt: ago(90) },
    { id: "w:t3", title: "ux-pass", status: "working", projectId: "matrix-os", updatedAt: ago(20), pr: { state: "open" } },
    { id: "w:t4", title: "idle-one", status: "idle", updatedAt: ago(30) },
    { id: "w:t5", title: "wants-merge", status: "needs-you", updatedAt: ago(2), pr: { state: "open" } },
  ],
};
const BUILD: SidebarComputerSource = {
  id: "computer:build", label: "build-server", kind: "owned", connection: "connected",
  projects: [{ id: "deploy", name: "deploy" }],
  terminals: [
    { id: "b:t0", title: "reconnect-fix", status: "working", projectId: "deploy", updatedAt: ago(1), incarnation: "i0" },
    { id: "b:t1", title: "api-soak", status: "failed", meta: "3 of 1200 requests timed out", projectId: "deploy", updatedAt: ago(60) },
    { id: "b:t2", title: "worker-1", status: "needs-you", projectId: "deploy", updatedAt: ago(3), incarnation: "i2" },
  ],
};
const AGENTS: SidebarAgentSource[] = [
  { computerId: "computer:build", nodeId: "n1", title: "reconnect-fix", status: "working", terminalId: "b:t0", incarnation: "i0", live: true, harness: "claude" },
  { computerId: "computer:build", nodeId: "n2", parentNodeId: "n1", title: "worker-1", status: "needs-you", terminalId: "b:t2", incarnation: "i2", live: true, harness: "codex" },
];
const CHATS: SidebarChatSource[] = [
  { id: "c1", title: "Plan launch week", status: "needs-you", updatedAt: ago(10) },
  { id: "c2", title: "Research", status: "done", updatedAt: ago(5) },
];
const SOURCES: SidebarSources = { computers: [MAIN, BUILD], chats: CHATS, agents: AGENTS, now: NOW };

const titles = (items: readonly { title: string }[]) => items.map((item) => item.title);

describe("buildInboxModel", () => {
  it("groups needs-you (oldest waiting first, then failed) and review, and leaves working/idle/done items out", () => {
    const model = buildInboxModel(SOURCES);
    expect(titles(model.sections["needs-you"].items)).toEqual(["old-wait", "Plan launch week", "fix-flaky", "worker-1", "wants-merge", "api-soak"]);
    expect(titles(model.sections.review.items)).toEqual(["ux-pass"]);
    const failed = model.sections["needs-you"].items.find((item) => item.title === "api-soak")!;
    expect(failed.failed).toBe(true);
    expect(failed.reason).toBe("3 of 1200 requests timed out");
    expect(model.sections["needs-you"].items.filter((item) => item.failed)).toHaveLength(1);
  });

  it("an agent row stands for its terminal (listed once), links back to its parent, and keeps a sidebar row the host can open", () => {
    const model = buildInboxModel(SOURCES);
    const worker = model.sections["needs-you"].items.filter((item) => item.title === "worker-1");
    expect(worker).toHaveLength(1);
    expect(worker[0]).toMatchObject({ kind: "agent", parent: "reconnect-fix", project: "deploy", agent: "codex", computerId: "computer:build" });
    expect(worker[0]!.row).toMatchObject({ type: "session", key: "a:computer:build:n2", terminalKey: "t:computer:build:b:t2" });
    const chat = model.sections["needs-you"].items.find((item) => item.title === "Plan launch week")!;
    expect(chat.row).toMatchObject({ type: "chat", key: "chat:c1", chat: { id: "c1" } });
    expect(chat.computerId).toBeNull();
  });

  it("counts each tab, the sidebar badge and the subline facts (computers and projects among waiting items)", () => {
    const model = buildInboxModel(SOURCES);
    expect(model.counts).toEqual({ "needs-you": 6, review: 1, snoozed: 0, settled: 0, archive: 0 });
    expect(model.badge).toBe(6);
    expect(model.facts).toEqual({ needsYou: 6, review: 1, computers: 2, projects: 2 });
    expect(INBOX_TABS.map((tab) => tab.label)).toEqual(["Needs you", "Review", "Snoozed", "Settled today", "Archive"]);
  });

  it("filters to one computer (chats with no computer leave), drops the chips, and keeps the badge across all computers", () => {
    const model = buildInboxModel(SOURCES, { computerId: "computer:build" });
    expect(titles(model.sections["needs-you"].items)).toEqual(["worker-1", "api-soak"]);
    expect(model.sections.review.items).toEqual([]);
    expect(model.sections["needs-you"].items.every((item) => item.computerChip === undefined)).toBe(true);
    expect(model.badge).toBe(6);
    expect(model.facts.computers).toBe(1);
    expect(model.computerId).toBe("computer:build");
    expect(model.computers).toEqual([{ id: "computer:main", label: "Main" }, { id: "computer:build", label: "build-server" }]);
    // An unknown computer id (a removed computer) reads as All computers.
    expect(buildInboxModel(SOURCES, { computerId: "computer:gone" }).computerId).toBeNull();
  });

  it("the filter lists the account's computers too (QA: Main + QA Laptop), merged with the sources' by id; the subline still counts computers with waiting items", () => {
    const one: SidebarSources = { computers: [MAIN], now: NOW };
    expect(buildInboxModel(one).computers).toHaveLength(1);
    const model = buildInboxModel(one, { accountComputers: [{ id: "computer:main", label: "Main computer" }, { id: "computer:laptop", label: "QA Laptop" }] });
    expect(model.computers).toEqual([{ id: "computer:main", label: "Main" }, { id: "computer:laptop", label: "QA Laptop" }]);
    expect(model.facts.computers).toBe(1);
    // An account computer is a valid filter even with nothing listed on it.
    const laptop = buildInboxModel(one, { computerId: "computer:laptop", accountComputers: [{ id: "computer:laptop", label: "QA Laptop" }] });
    expect(laptop.computerId).toBe("computer:laptop");
    expect(laptop.sections["needs-you"].items).toEqual([]);
  });

  it("shows computer chips when the items span 2+ computers, none with one computer", () => {
    const all = buildInboxModel(SOURCES).sections["needs-you"].items;
    expect(all.find((item) => item.title === "api-soak")?.computerChip).toBe("build-server");
    expect(all.find((item) => item.title === "fix-flaky")?.computerChip).toBe("Main");
    const one = buildInboxModel({ computers: [MAIN], now: NOW }).sections["needs-you"].items;
    expect(one.length).toBeGreaterThan(0);
    expect(one.every((item) => item.computerChip === undefined)).toBe(true);
  });

  // Lead (97.9 on QA): with 2+ computers in the account (the filter shows), every row names its computer (Figma
  // 'build-server', 'Main'), even when everything waiting is on one of them. One computer: no chips.
  it("shows chips when the account has 2+ computers, even if every waiting item is on one", () => {
    const items = buildInboxModel({ computers: [MAIN], now: NOW }, { accountComputers: [{ id: "computer:main", label: "Main" }, { id: "computer:laptop", label: "QA Laptop" }] }).sections["needs-you"].items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.computerChip === "Main")).toBe(true);
  });

  // Lead (97.9): a failed chat's red line says why (Figma "3 of 1200 requests timed out after 10s"). WS-5's
  // failureReason (87147ba15b) is the reviewed, app-safe copy; it wins over the row meta, and only a failed chat shows it.
  it("a failed chat's reason line is WS-5's failureReason", () => {
    const sources: SidebarSources = { computers: [MAIN], now: NOW, chats: [
      { id: "c-failed", title: "Expenses", status: "failed", updatedAt: ago(5), failureReason: "The agent timed out. Check progress before trying again.", meta: "5m" },
      { id: "c-ok", title: "Plan", status: "needs-you", updatedAt: ago(5), failureReason: "stale reason" },
    ] };
    const items = buildInboxModel(sources).sections["needs-you"].items;
    expect(items.find((item) => item.title === "Expenses")?.reason).toBe("The agent timed out. Check progress before trying again.");
    expect(items.find((item) => item.title === "Plan")?.reason).toBeUndefined();
  });

  // Lead (97.9 on b8829e6854): chats run on a computer. The hosts name it on the chat's tab ref, and the Inbox row shows
  // its chip (Figma 'Main' on "Fix flaky reconnect test replied") even though the sidebar's Computer lens keeps chats in
  // their own "no computer" group (Figma 97.2).
  it("a chat's computer comes from its tab ref when the source names none, so it gets a chip", () => {
    const sources: SidebarSources = { computers: [MAIN], now: NOW, chats: [
      { id: "c1", title: "Plan launch week", status: "needs-you", updatedAt: ago(5), ref: { kind: "chat", computerId: "computer:main", chatId: "c1" } },
    ] };
    const item = buildInboxModel(sources, { accountComputers: [{ id: "computer:main", label: "Main" }, { id: "computer:laptop", label: "QA Laptop" }] }).sections["needs-you"].items.find((entry) => entry.kind === "chat");
    expect(item?.computerId).toBe("computer:main");
    expect(item?.computerChip).toBe("Main");
  });

  it("a split lists its waiting pane once, not the split container too", () => {
    const split: SidebarComputerSource = {
      ...MAIN, terminals: [
        { id: "s:a", title: "left", status: "idle", updatedAt: ago(5) },
        { id: "s:b", title: "right", status: "needs-you", updatedAt: ago(6) },
      ],
      splits: [{ id: "tab1", originTerminalId: "s:a", panes: [{ paneId: "p1", terminalId: "s:a" }, { paneId: "p2", terminalId: "s:b" }] }],
    };
    expect(titles(buildInboxModel({ computers: [split], now: NOW }).sections["needs-you"].items)).toEqual(["right"]);
  });

  it("caps each section and reports its true total", () => {
    const many: SidebarComputerSource = {
      ...MAIN, terminals: Array.from({ length: INBOX_LIMIT + 5 }, (_, index) => ({ id: `m:${index}`, title: `t${index}`, status: "needs-you" as const, updatedAt: ago(index) })),
    };
    const model = buildInboxModel({ computers: [many], now: NOW });
    expect(model.sections["needs-you"].items).toHaveLength(INBOX_LIMIT);
    expect(model.sections["needs-you"].total).toBe(INBOX_LIMIT + 5);
    expect(model.counts["needs-you"]).toBe(INBOX_LIMIT + 5);
    expect(buildInboxModel({ computers: [many], now: NOW }, { limit: 10 }).sections["needs-you"].items).toHaveLength(10);
  });

  it("Snoozed and Settled today are typed and empty until a source sends them; snoozed items leave Needs you", () => {
    expect(buildInboxModel(SOURCES).sections.snoozed.items).toEqual([]);
    expect(buildInboxModel(SOURCES).sections.settled.items).toEqual([]);
    const chats: SidebarChatSource[] = [
      { id: "s1", title: "wakes later", status: "needs-you", updatedAt: ago(10), lifecycle: { snoozedUntil: new Date(NOW + 3_600_000).toISOString() } },
      { id: "s2", title: "until reply", status: "needs-you", updatedAt: ago(10), lifecycle: { snooze: "until-reply" } },
      { id: "s3", title: "woke up", status: "needs-you", updatedAt: ago(10), lifecycle: { snoozedUntil: ago(1) } },
      { id: "d1", title: "settled now", status: "done", lifecycle: { settledAt: ago(30) } },
      { id: "d2", title: "settled earlier", status: "done", lifecycle: { settledAt: ago(120) } },
      { id: "d3", title: "settled days ago", status: "done", lifecycle: { settledAt: ago(3 * 24 * 60) } },
    ];
    const model = buildInboxModel({ computers: [], chats, now: NOW });
    expect(titles(model.sections["needs-you"].items)).toEqual(["woke up"]);
    expect(titles(model.sections.snoozed.items)).toEqual(["wakes later", "until reply"]);
    expect(titles(model.sections.settled.items)).toEqual(["settled now", "settled earlier"]);
    expect(model.counts).toMatchObject({ snoozed: 2, settled: 2 });
    expect(model.badge).toBe(1);
  });

  // Figma 97.9 vs QA d8f13809f0 (slice 3 Inbox fix): the subline is context or a failure reason, never the age.
  it("the subline gives context (↳ parent · project · space) or a failed item's reason, never its age", () => {
    const main: SidebarComputerSource = {
      ...MAIN, spaces: [{ id: "u1", name: "factory" }],
      terminals: [
        { id: "w:s1", title: "spaced", status: "needs-you", projectId: "matrix-os", spaceIds: ["u1"], updatedAt: ago(4) },
        { id: "w:f1", title: "failed-word", status: "failed", meta: "Failed", projectId: "matrix-os", updatedAt: ago(90) },
        { id: "w:f2", title: "failed-reason", status: "failed", meta: "exit 1", spaceId: "u1", updatedAt: ago(30) },
      ],
    };
    const chats: SidebarChatSource[] = [{ id: "c9", title: "Without running any shell command", status: "failed", meta: "16h", updatedAt: ago(16 * 60) }];
    const items = buildInboxModel({ computers: [main], chats, agents: AGENTS, now: NOW }).sections["needs-you"].items;
    const by = (title: string) => items.find((item) => item.title === title)!;
    expect(by("spaced").space).toBe("factory");
    expect(inboxItemSubline(by("spaced"))).toEqual({ text: "matrix-os · space factory", failed: false });
    // "Failed" and "16h" are a status word and an age, not reasons.
    expect(by("failed-word").reason).toBeUndefined();
    expect(inboxItemSubline(by("failed-word"))).toEqual({ text: "matrix-os", failed: true });
    expect(by("Without running any shell command").reason).toBeUndefined();
    expect(inboxItemSubline(by("Without running any shell command"))).toEqual({ text: "Failed", failed: true });
    expect(inboxItemSubline(by("failed-reason"))).toEqual({ text: "exit 1 · space factory", failed: true });
    const worker = buildInboxModel(SOURCES).sections["needs-you"].items.find((item) => item.title === "worker-1")!;
    expect(inboxItemSubline(worker)).toEqual({ text: "↳ reconnect-fix · deploy", failed: false });
    for (const item of items) expect(inboxItemSubline(item).text).not.toMatch(/^\d+[mhd]$/);
  });

  it("a failed or exited terminal with an exit code says 'Exited with code N' in its subline and the sidebar's accessible name; a source's own reason wins", () => {
    const main = sidebarComputerSource({ id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [], now: NOW, sessions: [
      { name: "w:x1", title: "crashed", status: "degraded", exitCode: 137, updatedAt: ago(5) },
      { name: "w:x2", title: "finished", status: "exited", exitCode: 1, updatedAt: ago(5) },
      { name: "w:x3", title: "plain-fail", status: "degraded", exitCode: null, updatedAt: ago(5) },
    ] });
    expect(main.terminals.map((terminal) => [terminal.exitCode, terminal.meta])).toEqual([[137, "Exited with code 137"], [1, "Exited with code 1"], [null, "Failed"]]);
    const reasoned: SidebarComputerSource = { ...MAIN, terminals: [{ id: "w:x4", title: "reasoned", status: "failed", meta: "3 of 1200 requests timed out", exitCode: 1, updatedAt: ago(5) }, { id: "w:x5", title: "bare", status: "failed", exitCode: 2, updatedAt: ago(5) }] };
    const items = buildInboxModel({ computers: [main, reasoned], now: NOW }).sections["needs-you"].items;
    const by = (title: string) => items.find((item) => item.title === title)!;
    expect(inboxItemSubline(by("crashed"))).toEqual({ text: "Exited with code 137", failed: true });
    expect(inboxItemSubline(by("reasoned")).text).toBe("3 of 1200 requests timed out");
    expect(inboxItemSubline(by("bare")).text).toBe("Exited with code 2");
    const rows = buildSidebarModel(DEFAULT_SIDEBAR_CONFIG, { computers: [main], now: NOW }).rows;
    const crashed = rows.find((row) => row.type === "session" && row.session.title === "crashed");
    expect(crashed?.type === "session" ? crashed.session.meta : null).toBe("Exited with code 137");
  });
});
