import { describe, expect, it } from "vitest";
import { reduceTerminalEvents, EMPTY_TERMINAL_EVENTS_STATE } from "../../packages/ui/src/terminal-agents/events-state";
import { hostedSidebarProjection } from "../../packages/ui/src/studio/model/hosted-sidebar-projection";
import type { SidebarTerminalSource } from "../../packages/ui/src/studio/model/sidebar-model";

const workspaceId = `tws_${"a".repeat(32)}`;
const parentRef = { workspaceId, tabId: `tt_${"1".repeat(32)}` };
const childRef = { workspaceId, tabId: `tt_${"2".repeat(32)}` };
const parentId = `${workspaceId}:${parentRef.tabId}`;
const childId = `${workspaceId}:${childRef.tabId}`;
const first = `ti_${"1".repeat(32)}`;
const second = `ti_${"2".repeat(32)}`;
const previous = `ti_${"3".repeat(32)}`;
const now = Date.parse("2026-12-11T12:00:00Z");

const terminal = (id: string, incarnation: string): SidebarTerminalSource => ({ id, incarnation, title: "user@host:~", status: "idle", cwd: "projects/repo", agent: "claude", process: "claude" });
const listed = [terminal(parentId, first), {
  ...terminal(childId, second), herdrSession: "shell", herdrSpaceId: "old-space", herdrTabId: "old-tab", herdrTab: "Stale imported title",
}];
function events(parentIncarnation = first, childIncarnation = second) {
  return reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [
    { ref: parentRef, name: "legacy parent", cwd: "projects/repo", state: "live", sidebar: {
      incarnation: parentIncarnation, workspaceTab: { workspaceId, tabId: "herdr_tab", tabName: "Review" }, foreground: { name: "node", agent: "codex" },
    } },
    { ref: childRef, name: "user@host:~", cwd: "projects/repo", state: "live", agentFacts: { observedAtMs: now, foreground: { name: "claude" } }, sidebar: {
      incarnation: childIncarnation, workspaceTab: { workspaceId, tabId: "sidekick" }, agentSessionTitle: "Check tests", parent: { key: parentId, incarnation: parentIncarnation },
    } },
  ] });
}

describe("hosted Studio presentation", () => {
  it("joins current tab and parent incarnations and never borrows legacy foreground", () => {
    const projection = hostedSidebarProjection(listed, events(), now);
    expect(projection.terminals).toMatchObject([
      { id: parentId, incarnation: first, workspaceTab: { tabName: "Review" }, agent: "codex", process: "node" },
      { id: childId, incarnation: second, parentTerminalId: parentId, agent: null, process: null, agentSessionTitle: "Check tests" },
    ]);
    expect(projection.titleOf(childId)).toBe("Check tests");
    expect(projection.presenceOf(childId)).toMatchObject({ agent: null, program: null });
    expect(projection.presenceOf(parentId)?.children).toMatchObject([{ id: childId, title: "Check tests", agent: null }]);
  });

  it("uses the current action only from the opted-in fact for the same incarnation", () => {
    const currentAction = { text: "Running tests", state: "working", source: "program-report" };
    const snapshot = (incarnation: string) => reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{
      ref: parentRef, name: "Build", cwd: "projects/repo", state: "live", statusMessage: "Old unscoped message",
      sidebar: { incarnation, workspaceTab: { workspaceId, tabId: parentRef.tabId }, foreground: { name: "codex" }, currentAction },
    }] });
    const read = (state: ReturnType<typeof snapshot>) => hostedSidebarProjection(listed, state, now).terminals[0]?.currentAction;
    expect(read(snapshot(first))).toEqual(currentAction);
    expect(read(snapshot(previous)) ?? null).toBeNull();
    const cleared = reduceTerminalEvents(snapshot(first), { type: "event", seq: 2, event: { kind: "sidebar", ref: parentRef, facts: null } });
    expect(read(cleared) ?? null).toBeNull();
  });

  it("keeps status only on a connected legacy owner stream, excluding discarded and mismatched facts", () => {
    const legacy = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, { type: "snapshot", seq: 1, tabs: [{
      ref: parentRef, name: "legacy shell title", cwd: "projects/repo", state: "live", agentStatus: "blocked", statusMessage: "Private status line",
    }] });
    const view = hostedSidebarProjection(listed, legacy, now);
    expect(view.terminals[0]).toMatchObject({ status: "needs-you", title: "repo", agent: null, process: null, parentTerminalId: null });
    expect(view.presenceOf(parentId)).toEqual({ status: "needs-you", agent: null, program: null, activity: null });
    const discarded = reduceTerminalEvents(events(), { type: "event", seq: 2, event: { kind: "sidebar", ref: parentRef, facts: null } });
    expect(hostedSidebarProjection(listed, discarded, now).presenceOf(parentId)).toBeNull();
    expect(hostedSidebarProjection(listed, events(previous), now).presenceOf(parentId)).toBeNull();
    expect(hostedSidebarProjection(listed, { ...legacy, connected: false }, now).presenceOf(parentId)).toBeNull();
  });

  it.each(["missed", "shutdown"])("withholds legacy and typed observations after %s until the replacement snapshot", (type) => {
    const tabs = [
      { ref: parentRef, name: "legacy tab", cwd: "projects/repo", state: "live", agentStatus: "blocked" },
      { ref: childRef, name: "typed tab", cwd: "projects/repo", state: "live",
        currentFolder: { cwd: "projects/current", incarnation: second, updatedAt: new Date(now).toISOString() },
        sidebar: { incarnation: second, workspaceTab: { workspaceId, tabId: childRef.tabId, tabName: "Typed tab" } },
      },
    ];
    const snapshot = { type: "snapshot", seq: 1, tabs };
    const started = reduceTerminalEvents(EMPTY_TERMINAL_EVENTS_STATE, snapshot);
    const withTeam = reduceTerminalEvents(started, { type: "team", seq: 2, tabs: {} });
    expect(withTeam.team).toEqual({});
    expect(hostedSidebarProjection(listed, withTeam, now).presenceOf(parentId)?.status).toBe("needs-you");
    const gap = reduceTerminalEvents(withTeam, { type, seq: 3 });
    expect(gap.connected).toBe(false);
    expect(gap.team).toBeUndefined();
    expect(gap.tabs[childId]).toMatchObject({ sidebar: null, currentFolder: null });
    expect(hostedSidebarProjection(listed, gap, now).presenceOf(parentId)).toBeNull();
    const next = reduceTerminalEvents(gap, { ...snapshot, seq: 4 });
    expect(next.connected).toBe(true);
    expect(hostedSidebarProjection(listed, next, now).presenceOf(parentId)?.status).toBe("needs-you");
    expect(next.tabs[childId]?.currentFolder?.cwd).toBe("projects/current");
  });

  it("suppresses a stale parent and avoids accepting a stale child after ref reuse or loss of the runtime", () => {
    const stale = hostedSidebarProjection(listed, events(previous), now);
    expect(stale.terminals[0]).toMatchObject({ id: parentId, incarnation: first, foregroundAgent: null, agent: null, process: null });
    expect(stale.terminals[1]?.parentTerminalId).toBeNull();
    expect(stale.presenceOf(parentId)?.children).toBeUndefined();
    expect(hostedSidebarProjection(listed, events(first, previous), now).titleOf(childId)).toBe("Stale imported title");
    expect(hostedSidebarProjection(listed, null, now).titleOf(parentId)).toBe("repo");
  });
});
