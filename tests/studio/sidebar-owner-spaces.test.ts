import { describe, expect, it } from "vitest";
import type { StudioSpace, StudioSpaceComputer, StudioSpaceMembership } from "@matrix-os/contracts/studio";
import { DEFAULT_SIDEBAR_CONFIG, buildSidebarModel, buildSpacePageModel, type SidebarOwnerSpaces, type SidebarSources } from "@matrix-os/ui/studio/model";
import { sidebarStudioSpaceFacts, withSidebarOwnerSpaces } from "../../packages/ui/src/studio/model/sidebar-owner-spaces";
import { hostedSidebarProjection } from "../../packages/ui/src/studio/model/hosted-sidebar-projection";
import { EMPTY_TERMINAL_EVENTS_STATE, reduceTerminalEvents } from "../../packages/ui/src/terminal-agents/events-state";

const main = { kind: "runtime", runtimeSlot: "primary" } satisfies StudioSpaceComputer;
const laptop = { kind: "runtime", runtimeSlot: "owned-laptop" } satisfies StudioSpaceComputer;
const local = { kind: "native", deviceId: "16be9655-1a71-47d1-80d2-8b97099ea133", sshHost: "ci" } satisfies StudioSpaceComputer;
const scopeIds = { "computer:main": main, "computer:laptop": laptop, "ssh:ci": local };
const linkedId = "16be9655-1a71-47d1-80d2-8b97099ea134";
const manualId = "16be9655-1a71-47d1-80d2-8b97099ea135";
const workspaceId = `tws_${"1".repeat(32)}`;
const ref = (n: string) => `${workspaceId}:tt_${n.repeat(32)}`;
const incarnation = `ti_${"1".repeat(32)}`;
const now = Date.parse("2026-12-11T12:00:00Z");
const base = { source: { kind: "created" }, revision: 1, color: null, placement: { kind: "all" }, pinned: false, updatedAt: new Date(now).toISOString() } as const;
const one: StudioSpace = { ...base, id: linkedId, name: "Release", linkedProject: { folder: { computer: main, path: "projects/release" }, repoKey: "github.com/owner/release" } };
const two: StudioSpace = { ...base, id: manualId, name: "Investigations", linkedProject: null };
const ownerSpaces: SidebarOwnerSpaces = { spaces: [one, two], computers: scopeIds };
const sources: SidebarSources = {
  now,
  computers: [
    { id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [], terminals: [
      { id: ref("1"), title: "Main release", workspaceTab: { tabName: "Main release" }, status: "idle", incarnation, cwd: "projects/release/sub", currentFolder: "projects/elsewhere" },
      { id: ref("2"), title: "Moved later", workspaceTab: { tabName: "Moved later" }, status: "idle", incarnation, cwd: "projects/elsewhere", currentFolder: "projects/release" },
    ] },
    { id: "computer:laptop", label: "Laptop", kind: "matrix", connection: "connected", projects: [], terminals: [
      { id: ref("3"), title: "Laptop release", workspaceTab: { tabName: "Laptop release" }, status: "idle", incarnation, cwd: "worktrees/release" },
    ] },
    { id: "ssh:ci", label: "CI", kind: "ssh", connection: "connected", projects: [], terminals: [
      { id: "ci/t2", title: "CI workflow", workspaceTab: { tabName: "CI workflow" }, status: "idle", createdAtMs: now },
      { id: "t2", title: "Wrong address", workspaceTab: { tabName: "Wrong address" }, status: "idle", createdAtMs: now },
      { id: "ci/t3", title: "Unknown previous instance", workspaceTab: { tabName: "Unknown previous instance" }, status: "idle" },
    ] },
  ],
  chats: [{ id: "chat_release", title: "Release discussion", status: "working", computerId: "computer:main" }],
};

describe("Owner space membership", () => {
  it("places an individually assigned worker in its Space without duplicating it under the coordinator", () => {
    const managedId = "computer:main";
    const managed = {
      ...sources,
      agents: [
        { nodeId: "coordinator", computerId: managedId, runtimeSlot: "primary", terminalId: ref("1"), incarnation, title: "Coordinator", status: "working" as const, live: true },
        { nodeId: "worker", computerId: managedId, runtimeSlot: "primary", terminalId: ref("2"), incarnation, parentNodeId: "coordinator", title: "Worker", status: "working" as const, live: true },
      ],
    };
    const facts = sidebarStudioSpaceFacts(managed, scopeIds);
    const worker = facts.find(({ item }) => item.kind === "agent" && item.nodeId === "worker")!.item;
    const coordinator = facts.find(({ item }) => item.kind === "agent" && item.nodeId === "coordinator")!.item;
    const view = (memberships: StudioSpaceMembership[]) => withSidebarOwnerSpaces(managed, ownerSpaces, facts, memberships);
    const input = { spaceId: manualId, item: worker, present: true };
    const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "workspace" as const, thenBy: "none" as const };
    const sidebar = buildSidebarModel(config, view([input])).rows;
    const scope = sidebar.findIndex((row) => row.type === "group" && row.scope?.id === `user:${manualId}`);
    const rows = sidebar.filter((row) => row.type === "session" && row.node?.nodeId === "worker");
    expect(rows).toHaveLength(1);
    expect(sidebar[scope + 1]).toBe(rows[0]);
    const alone = buildSpacePageModel(config, view([input]), `user:${manualId}`)!;
    expect(alone.rows.filter((row) => row.type === "session").map((row) => row.node?.nodeId)).toEqual(["worker"]);
    const together = buildSpacePageModel(config, view([input, { ...input, item: coordinator }]), `user:${manualId}`)!;
    const parent = together.rows.find((row) => row.type === "session" && row.node?.nodeId === "coordinator");
    const child = together.rows.find((row) => row.type === "session" && row.node?.nodeId === "worker");
    expect(parent).toBeDefined();
    expect(child?.depth).toBe(parent!.depth + 1);
    const withoutWorker = buildSpacePageModel(config, view([{ ...input, present: false }, { ...input, item: coordinator }]), `user:${manualId}`)!;
    expect(withoutWorker.rows.filter((row) => row.type === "session").map((row) => row.node?.nodeId)).toEqual(["coordinator"]);
    const shell = facts.find(({ item }) => item.kind === "terminal" && `${item.workspaceId}:${item.tabId}` === ref("2"))!.item;
    const agentInSpace = view([input, { ...input, item: shell, present: false }]);
    const retained = buildSpacePageModel(config, agentInSpace, `user:${manualId}`)!;
    expect.soft(retained.rows.filter((row) => row.type === "session").map((row) => row.node?.nodeId)).toEqual(["worker"]);
    const snoozed = view([input, { ...input, item: coordinator }]);
    snoozed.agents = snoozed.agents?.map((node) => node.nodeId === "coordinator"
      ? { ...node, lifecycle: { snoozedUntil: new Date(now + 3_600_000).toISOString() } } : node);
    const afterSnooze = buildSpacePageModel(config, snoozed, `user:${manualId}`)!;
    expect(afterSnooze.rows.filter((row) => row.type === "session").map((row) => row.node?.nodeId)).toEqual(["worker"]);
  });

  it("keeps both assigned workers visible when pruning a separate Space makes their coordinator settled", () => {
    const computerId = "computer:main";
    const updatedAt = new Date(now - 60_000).toISOString();
    const managedRows = [
      { nodeId: "coordinator", terminalId: ref("1"), title: "Coordinator", status: "done" as const,
        lifecycle: { settledAt: new Date(now - 1_000).toISOString(), settleReason: "manual" as const } },
      { nodeId: "idle-worker", terminalId: ref("2"), title: "Idle worker", status: "idle" as const, parentNodeId: "coordinator" },
      { nodeId: "working-worker", terminalId: ref("4"), title: "Working worker", status: "working" as const, parentNodeId: "coordinator" },
    ];
    const managed: SidebarSources = {
      now,
      computers: [{ ...sources.computers[0]!, terminals: managedRows.map(({ terminalId: id, title, status }) => ({
        id, incarnation, title, status, updatedAt, workspaceTab: { tabName: title },
      })) }],
      agents: managedRows.map((row) => ({ ...row, computerId, runtimeSlot: "primary", incarnation, updatedAt, live: true })),
    };
    const facts = sidebarStudioSpaceFacts(managed, scopeIds);
    const memberships = facts.flatMap(({ item }) => item.kind === "agent" ? [{
      item, present: true, spaceId: item.nodeId === "working-worker" ? linkedId : manualId,
    }] : []);
    const input = withSidebarOwnerSpaces(managed, ownerSpaces, facts, memberships);
    const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "workspace" as const, thenBy: "none" as const };
    const sidebar = buildSidebarModel(config, input);
    const title = (rows: typeof sidebar.rows) => rows.flatMap((row) => row.type === "session" ? [row.session.title] : []);
    expect.soft(title(sidebar.rows)).toEqual(["Working worker", "Idle worker"]);
    for (const [id, expected] of [[manualId, "Idle worker"], [linkedId, "Working worker"]] as const) {
      const group = sidebar.rows.findIndex((row) => row.type === "group" && row.scope?.id === `user:${id}`);
      expect.soft(sidebar.rows[group + 1]).toMatchObject({ type: "session", session: { title: expected } });
      expect.soft(title(buildSpacePageModel(config, input, `user:${id}`)!.rows)).toEqual([expected]);
    }
    expect(sidebar.settles).toHaveLength(0);
  });

  it("uses exact launch and manually added identities across computers, with no stale or cwd assignment", () => {
    const laptopSource = sources.computers[1]!;
    const projectLaptop = (observed: string) => {
      const tabId = ref("3").split(":")[1];
      const events = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{
        ref: { workspaceId, tabId }, name: "Laptop release", cwd: "unrelated/new-folder", state: "live",
        sidebar: { incarnation: observed, workspaceTab: { workspaceId, tabId, tabName: "Laptop release" }, launchRepoKey: "github.com/owner/release" },
      }] });
      return { ...sources, computers: sources.computers.map((computer) => computer === laptopSource
        ? { ...computer, terminals: hostedSidebarProjection(computer.terminals, events, now).terminals }
        : computer) };
    };
    const withLaptop = projectLaptop(incarnation);
    const facts = sidebarStudioSpaceFacts(withLaptop, scopeIds);
    expect(facts.find(({ rowKey }) => rowKey.endsWith(ref("3")))?.launch).toMatchObject({
      folder: { computer: laptop, path: "worktrees/release" }, repoKey: "github.com/owner/release",
    });
    expect(sidebarStudioSpaceFacts(projectLaptop(`ti_${"2".repeat(32)}`), scopeIds)
      .find(({ rowKey }) => rowKey.endsWith(ref("3")))?.launch?.repoKey).toBeUndefined();
    const mainFact = facts.find(({ item }) => item.kind === "terminal" && `${item.workspaceId}:${item.tabId}` === ref("1"))!;
    const chat = facts.find(({ item }) => item.kind === "chat")!.item;
    const native = facts.find(({ item }) => item.kind === "native-terminal")!.item;
    expect(facts.filter(({ item }) => item.kind === "native-terminal")).toEqual([expect.objectContaining({ item: expect.objectContaining({ address: "ci/t2", createdAtMs: now, computer: local }) })]);
    const memberships: StudioSpaceMembership[] = [
      { spaceId: manualId, item: mainFact.item, present: true },
      { spaceId: manualId, item: chat, present: true },
      { spaceId: manualId, item: native, present: true },
      { spaceId: linkedId, item: { ...native, createdAtMs: now - 1 } as typeof native, present: true },
    ];
    const viewed = withSidebarOwnerSpaces(withLaptop, ownerSpaces, facts, memberships);
    const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "workspace" as const, thenBy: "none" as const };
    const linked = buildSpacePageModel(config, viewed, `user:${linkedId}`)!;
    const manual = buildSpacePageModel(config, viewed, `user:${manualId}`)!;
    const titles = (rows: typeof linked.rows) => rows.flatMap(row => row.type === "session" ? [row.session.title] : row.type === "chat" ? [row.chat.title] : []);
    expect(titles(linked.rows).sort()).toEqual(["Laptop release", "Main release"]);
    expect(titles(manual.rows).sort()).toEqual(["CI workflow", "Main release", "Release discussion"]);
    const sidebar = buildSidebarModel(config, viewed).rows;
    expect(titles(sidebar).filter(title => title === "Main release")).toHaveLength(1);
    expect(titles(sidebar)).toContain("Moved later");
    expect(sidebar.find(row => row.type === "session" && row.session.id === ref("1"))).toMatchObject({ extraSpaces: 1, computerChip: "Main" });

    const removed = withSidebarOwnerSpaces(withLaptop, ownerSpaces, facts, [...memberships, { spaceId: linkedId, item: mainFact.item, present: false }]);
    expect(titles(buildSpacePageModel(config, removed, `user:${linkedId}`)!.rows)).toEqual(["Laptop release"]);
  });
});
