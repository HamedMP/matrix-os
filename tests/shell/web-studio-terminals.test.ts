import { describe, expect, it } from "vitest";
import { webTerminalSessions, webStudioComputer, webTerminalTitleOf } from "../../shell/src/components/studio/web-studio-terminals";
import { parseTerminalRefKey } from "../../shell/src/components/terminal/terminal-session-id";
import { DEFAULT_SIDEBAR_CONFIG, buildSidebarModel, hostedSidebarProjection, sidebarComputerSource } from "@matrix-os/ui/studio/model";

const workspaces = {
  workspaces: [
    {
      id: "tws_main",
      scope: "main",
      tabs: [
        { id: "tt_a", name: "Terminal", status: "running", revision: 3, accessScope: "owner", updatedAt: "2026-12-09T13:00:00.000Z" },
        { id: "tt_b", name: "fix-ci", status: "exited", revision: 1, accessScope: "owner", agent: { providerId: "claude" } },
        { id: "tt_chat", name: "chat-owned", status: "running", revision: 1, accessScope: "chat" },
      ],
    },
    { id: "tws_proj", scope: "project", projectId: "matrix-os", tabs: [{ id: "tt_c", name: "tests", status: "failed", revision: 2 }] },
    { id: "bad", tabs: "nope" },
  ],
};

describe("Web Studio terminals (sidebar shows the computer's real terminal tabs)", () => {
  it("uses saved names, current folders or exact IDs for owner inventory tabs", () => {
    const incarnation = `ti_${"a".repeat(32)}`;
    const body = { workspaces: [{ id: "tws_p", tabs: [
      { id: "tt_1", name: "Terminal", status: "running", cwd: "projects/scratchpad" },
      { id: "tt_2", name: "Terminal", status: "running", incarnation, cwd: "projects/old",
        currentFolder: { cwd: "projects/matrix-os", incarnation, updatedAt: "2026-12-11T12:00:00.000Z" } },
      { id: "tt_3", name: "Terminal", status: "running" },
      { id: "tt_4", name: "Build notes", status: "running", cwd: "projects/ignore-this" },
    ] }] };
    expect(webTerminalSessions(body).map(({ name, title }) => [name, title])).toEqual([
      ["tws_p:tt_1", "scratchpad"], ["tws_p:tt_2", "matrix-os"], ["tws_p:tt_3", "tws_p:tt_3"], ["tws_p:tt_4", "Build notes"],
    ]);
  });
  it("uses a verified hosted topic before pane cwd and does not revive a cleared adopted name", () => {
    const ref = { workspaceId: `tws_${"1".repeat(32)}`, tabId: `tt_${"2".repeat(32)}` };
    const id = `${ref.workspaceId}:${ref.tabId}`;
    const incarnation = `ti_${"3".repeat(32)}`;
    const adopted = { id, status: "idle" as const, title: "Listed prompt", herdrTab: "Listed name", incarnation };
    const now = Date.parse("2026-12-11T13:00:00Z");
    const title = (agentSessionTitle?: string, observedIncarnation = incarnation) => {
      const projection = hostedSidebarProjection([adopted], { connected: true, tabs: {
        [id]: { ref, cwd: "", state: "live", name: "live", sidebar: {
          incarnation: observedIncarnation, workspaceTab: ref, agentSessionTitle,
        } },
      } }, now);
      return webTerminalTitleOf(new Map(), new Map(), new Map([[id, adopted]]),
        new Map(projection.terminals.map(item => [item.id, item])))(id, "projects/scratchpad");
    };
    expect(title("Review the build")).toBe("Review the build");
    expect(title()).toBe("scratchpad");
    expect(title("Other run", `ti_${"4".repeat(32)}`)).toBe("Listed name");
  });

  it("uses the same canonical display fallback and attach key in Workspace and pane chrome", () => {
    const workspaceId = "tws_00000000000000000000000000000001";
    const tabId = "tt_00000000000000000000000000000001";
    const ref = `${workspaceId}:${tabId}`;
    const [session] = webTerminalSessions({ workspaces: [{ id: workspaceId, tabs: [{ id: tabId, name: "Terminal", status: "running" }] }] });
    const parsedRef = parseTerminalRefKey(session.name);
    expect(parsedRef).toEqual({ workspaceId, tabId });
    const computer = sidebarComputerSource({ id: "host", label: "Host", kind: "matrix", connection: "connected", projects: [], sessions: [session], now: 0 });
    computer.terminals[0] = { ...computer.terminals[0]!, workspaceTab: { ...parsedRef!, tabName: session.savedTabName } };
    const { rows } = buildSidebarModel({ ...DEFAULT_SIDEBAR_CONFIG, groupBy: "workspace", thenBy: "none" }, { computers: [computer], now: 0 });
    const row = rows.find(row => row.type === "session");
    const titleOf = webTerminalTitleOf(new Map([[ref, session]]), new Map(), new Map());

    expect(row).toMatchObject({ session: { id: ref, title: ref } });
    expect(titleOf(ref)).toBe(ref);
    expect(titleOf(ref, "projects/scratchpad")).toBe("scratchpad");
  });

  it("lists every owner terminal tab as `workspaceId:tabId`, skipping Chat-owned tabs and malformed entries", () => {
    const sessions = webTerminalSessions(workspaces);
    expect(sessions.map((s) => s.name)).toEqual(["tws_main:tt_a", "tws_main:tt_b", "tws_proj:tt_c"]);
    expect(sessions[0]).toMatchObject({ title: "tws_main:tt_a", savedTabName: "Terminal", status: "active", visualStatus: "idle", updatedAt: "2026-12-09T13:00:00.000Z" });
    expect(sessions[1]).toMatchObject({ status: "exited", agent: "claude" });
    expect(sessions[2]).toMatchObject({ status: "degraded", projectId: "matrix-os" });
  });

  // Lead (QA 746e014ef4): a project's first terminal starts in projects/<slug>/repo but the pane header said ~/projects.
  it("keeps each terminal's start folder (cwd, relative to home)", () => {
    const body = { workspaces: [{ id: "tws_p", tabs: [
      { id: "tt_1", name: "spry-sparrow", status: "running", cwd: "projects/fid-team-wt2/repo" },
      { id: "tt_2", name: "home", status: "running", cwd: "" },
    ] }] };
    const sessions = webTerminalSessions(body);
    expect(sessions.map((session) => session.cwd ?? null)).toEqual(["projects/fid-team-wt2/repo", ""]);
  });

  // WS-1 live cwd (`?cwd=live`): a tab carries `currentFolder { cwd, updatedAt, incarnation }`; a malformed one is
  // dropped (unknown), never fatal, and null stays null (cleared).
  it("keeps each tab's live currentFolder fact, dropping malformed ones", () => {
    const inc = `ti_${"a".repeat(32)}`;
    const body = { workspaces: [{ id: "tws_p", tabs: [
      { id: "tt_1", name: "a", status: "running", incarnation: inc, cwd: "code", currentFolder: { cwd: "code/x", updatedAt: "2026-12-10T12:00:00.000Z", incarnation: inc } },
      { id: "tt_2", name: "b", status: "running", currentFolder: null },
      { id: "tt_3", name: "c", status: "running", currentFolder: { cwd: 7 } },
      { id: "tt_4", name: "d", status: "running" },
    ] }] };
    expect(webTerminalSessions(body).map((session) => session.currentFolder)).toEqual([
      { cwd: "code/x", updatedAt: "2026-12-10T12:00:00.000Z", incarnation: inc }, null, undefined, undefined,
    ]);
  });

  it("keeps each tab's exit code (WS-1), an integer or null, dropping malformed ones", () => {
    const body = { workspaces: [{ id: "tws_p", tabs: [
      { id: "tt_1", name: "a", status: "exited", exitCode: 2 },
      { id: "tt_2", name: "b", status: "failed", exitCode: null },
      { id: "tt_3", name: "c", status: "exited", exitCode: 1.5 },
      { id: "tt_4", name: "d", status: "running" },
    ] }] };
    expect(webTerminalSessions(body).map((session) => session.exitCode)).toEqual([2, null, undefined, undefined]);
  });

  it("keeps the stored look on its own pane and ignores a malformed look", () => {
    const body = { workspaces: [{ id: "tws_p", tabs: [
      { id: "tt_left", name: "build", status: "running" },
      { id: "tt_right", name: "docs", status: "running", uiState: { themeOverrideId: "paper" } },
      { id: "tt_old", name: "old", status: "running", uiState: { themeOverrideId: 7, pinned: true } },
    ] }] };
    const sessions = webTerminalSessions(body);
    expect(sessions.map(session => session.themeOverrideId)).toEqual([undefined, "paper", undefined]);
    expect(sessions[2]?.pinned).toBe(true);
  });

  it("returns no sessions for a body that is not a workspace list", () => {
    expect(webTerminalSessions({ error: "x" })).toEqual([]);
  });

  it("groups the computer's terminals by project, unscoped ones under Terminals", () => {
    const computer = webStudioComputer({
      id: "computer:primary", label: "Main computer", connected: true,
      sessions: webTerminalSessions(workspaces), projects: [{ id: "matrix-os", slug: "matrix-os", name: "matrix-os" }], now: Date.parse("2026-12-09T13:02:00.000Z"),
    });
    expect(computer.connection).toBe("connected");
    expect(computer.projects.map((p) => [p.name, p.sessions.map((s) => s.title)])).toEqual([
      ["matrix-os", ["tests"]],
      ["Terminals", ["tws_main:tt_a", "fix-ci · claude"]],
    ]);
    expect(computer.projects[1]!.sessions[0]).toMatchObject({ id: "tws_main:tt_a", kind: "terminal", status: "idle", meta: "2m" });
  });
});
