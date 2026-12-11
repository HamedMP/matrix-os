import { describe, expect, it } from "vitest";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarModelConfig } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildSidebarModel, type SidebarComputerSource, type SidebarTerminalSource } from "../../packages/ui/src/studio/model/sidebar-model";

const config = { ...DEFAULT_SIDEBAR_CONFIG, groupBy: "workspace", thenBy: "none" } satisfies SidebarModelConfig;
const now = Date.parse("2026-12-11T12:00:00Z");
const workspaceTab = { workspaceId: "ws1", workspaceName: "Factory", tabId: "tab1", tabName: "Shipping" };
const terminal = (id: string, facts: Partial<SidebarTerminalSource> = {}): SidebarTerminalSource => ({ id, title: "user@host:~", status: "idle", ...facts });
const computer = (id: string, label: string, terminals: SidebarComputerSource["terminals"], splits?: SidebarComputerSource["splits"]): SidebarComputerSource => ({
  id, label, kind: "local", connection: "connected", terminals, splits, projects: [],
});
const sources = {
  now,
  computers: [
    computer("local", "This computer", [
      terminal("t1", { workspaceTab, agentSessionTitle: "Agent report", process: "codex", currentFolder: "~/src", incarnation: "origin" }),
      terminal("t2", { workspaceTab: { ...workspaceTab, tabId: "split-child", tabName: null }, process: "bash", currentFolder: "~/src/docs", status: "needs-you" }),
      terminal("t3", { workspaceTab: { ...workspaceTab, tabId: "subagent", tabName: null }, parentTerminalId: "t4", agentSessionTitle: "Check docs", process: "opencode" }),
      terminal("t4", { workspaceTab: { ...workspaceTab, tabId: "review", tabName: null }, agentSessionTitle: "Review", process: "claude-code" }),
      terminal("t5", { process: "unrecognized", agent: "codex" }),
      terminal("t6", { parentTerminalId: "t2", agentSessionTitle: "Review split output", process: "pi" }),
    ], [{ id: "view1", originTerminalId: "t1", panes: [{ paneId: "left", terminalId: "t1" }, { paneId: "right", terminalId: "t2" }] }]),
    computer("ssh:vps", "vps", [
      terminal("vps/t1", { workspaceTab, process: "pi", status: "working" }),
      terminal("vps/t6", { workspaceTab, process: "zsh", currentFolder: "~/work/branch" }),
      terminal("vps/t4", { workspaceTab: { ...workspaceTab, tabId: "remote", tabName: null }, parentTerminalId: "t4", currentFolder: "~/work/apps" }),
    ]),
  ],
};

const sessions = (rows: ReturnType<typeof buildSidebarModel>["rows"]) => rows.filter((row) => row.type === "session");

describe("Workspace sidebar", () => {
  it("keeps actual tabs, split panes and subagents under their own computer with exact open keys", () => {
    const { rows } = buildSidebarModel(config, sources);
    expect(rows.filter((row) => row.type === "computer").map((row) => row.computer.label)).toEqual(["This computer", "vps"]);
    expect(rows.filter((row) => row.type === "group" && row.group === "workspace")).toHaveLength(2);
    expect(rows.some((row) => row.type === "group" && row.group === "shelf")).toBe(false);
    const items = sessions(rows);
    const split = items.find((row) => row.key === "t:local:t1")!;
    const pane = items.find((row) => row.pane?.paneId === "right")!;
    const parent = items.find((row) => row.session.id === "t4")!;
    const child = items.find((row) => row.session.id === "t3")!;
    const remote = items.find((row) => row.session.id === "vps/t4")!;
    const sharedTab = items.find((row) => row.computerId === "ssh:vps" && row.inert)!;
    expect(split.session).toMatchObject({ title: "Shipping", id: "t1", incarnation: "origin", agent: "codex", status: "needs-you" });
    expect(pane).toMatchObject({ depth: split.depth + 1, session: { title: "docs", id: "t2", status: "needs-you" } });
    expect(items).toContainEqual(expect.objectContaining({ depth: pane.depth + 1, session: expect.objectContaining({ id: "t6", title: "Review split output" }) }));
    expect(parent.session).toMatchObject({ title: "Review", agent: "claude" });
    expect(child).toMatchObject({ depth: parent.depth + 1, session: { id: "t3", title: "Check docs", agent: "opencode" } });
    expect(remote).toMatchObject({ depth: parent.depth, session: { id: "vps/t4", title: "apps" } });
    expect(sharedTab.session).toMatchObject({ title: "Shipping", agent: "pi", status: "working" });
    for (const id of ["vps/t1", "vps/t6"]) {
      expect(items.filter((row) => row.session.id === id && !row.inert)).toEqual([expect.objectContaining({ depth: sharedTab.depth + 1 })]);
    }
    const standalone = items.find((row) => row.session.id === "t5")!;
    expect(standalone.depth).toBeLessThan(parent.depth);
    expect(standalone.session.title).toBe("t5");
    expect(standalone.session.agent).toBeUndefined();
    expect(items.every((row) => !row.computerChip && row.session.title !== "user@host:~")).toBe(true);
  });

  it("keeps a native child in its own group when the split parent is only a saved placeholder", () => {
    const child = terminal("t3", { workspaceTab: { workspaceId: "child-space", workspaceName: "Child workspace", tabId: "child" }, parentTerminalId: "t2" });
    const origin = terminal("t1", { workspaceTab });
    const split = { id: "split", originTerminalId: "t1", panes: [{ paneId: "left", terminalId: "t1" }, { paneId: "right", terminalId: "t2" }] };
    const { rows } = buildSidebarModel(config, { now, computers: [computer("local", "This computer", [origin, child], [split])] });
    const header = rows.find((row) => row.type === "group" && row.label === "Child workspace");
    expect(header).toBeDefined();
    expect(sessions(rows).find((row) => row.session.id === "t3")?.depth).toBe(header!.depth + 1);
  });

  it("keeps the existing Project grouping when a native parent belongs to a split", () => {
    const child = terminal("t3", { currentFolder: "~/child", parentTerminalId: "t2" });
    const terminals = [terminal("t1", { currentFolder: "~/split" }), terminal("t2"), child];
    const split = { id: "split", originTerminalId: "t1", panes: [{ paneId: "left", terminalId: "t1" }, { paneId: "right", terminalId: "t2" }] };
    const { rows } = buildSidebarModel({ ...config, groupBy: "project" }, { now, computers: [computer("local", "This computer", terminals, [split])] });
    const header = rows.find((row) => row.type === "group" && row.label === "~/child");
    expect(header).toBeDefined();
    expect(sessions(rows).find((row) => row.session.id === "t3")?.depth).toBe(header!.depth + 1);
  });

  it("keeps same-ID imported tabs from different Herdr sessions separate when neither has a space", () => {
    const base = computer("local", "This computer", []);
    const imported = (session: string) => ({ session, terminals: ["t1", "t2"].map((address) => ({
      address, title: "user@host:~", spaceId: null, spaceName: null, tabId: "shared", tabName: session, adopted: false,
    })) });
    const { rows } = buildSidebarModel(config, { now, computers: [{ ...base, herdr: { adoptedLoaded: false, sessions: [imported("alpha"), imported("beta")] } }] });
    expect(sessions(rows).filter((row) => row.expanded).map((row) => [row.session.title, row.depth])).toEqual([["alpha", 1], ["beta", 1]]);
  });

  it("uses the current topic, folder or exact pane address when its label is generic", () => {
    const genericTab = { tabName: " Terminal " };
    const fixtures = [
      terminal("ci/t1", { workspaceTab: genericTab, agentSessionTitle: " Fix build ", currentFolder: "~/src" }),
      terminal("ci/t2", { workspaceTab: genericTab, agentSessionTitle: "terminal", currentFolder: "~/scratchpad/", cwd: "~/src" }),
      terminal("ci/t3", { workspaceTab: genericTab, currentFolder: "", cwd: "~/src" }),
      terminal("ci/t4", { workspaceTab: genericTab, agentSessionTitle: " ", currentFolder: "~/Terminal" }),
      terminal("ci/t5", { workspaceTab: { tabName: "Release prep" }, agentSessionTitle: "Fix build" }),
    ];
    const { rows } = buildSidebarModel(config, { now, computers: [computer("ssh:ci", "ci", fixtures)] });
    expect(Object.fromEntries(sessions(rows).map(({ session }) => [session.id, session.title]))).toEqual({
      "ci/t1": "Fix build",
      "ci/t2": "scratchpad",
      "ci/t3": "Home",
      "ci/t4": "ci/t4",
      "ci/t5": "Release prep",
    });
  });

  it("uses folder fallback and responds to a typed title and foreground update through the same key", () => {
    const base = computer("local", "This computer", [terminal("t1", { currentFolder: "~/src" })]);
    const read = (computer: SidebarComputerSource, filter?: string) => sessions(buildSidebarModel(config, { now, computers: [computer] }, { filter }).rows);
    expect(read(base)).toMatchObject([{ key: "t:local:t1", session: { title: "src" } }]);
    const renamed = { ...base, terminals: [terminal("t1", { workspaceTab, process: "/bin/codex", status: "working" })] };
    expect(read(renamed, "shipping")).toMatchObject([{ key: "t:local:t1", session: { title: "Shipping", status: "working", agent: "codex" } }]);
    expect(read(renamed, "user@host")).toEqual([]);
    expect(buildSidebarModel({ ...config, thenBy: "status" }, { now, computers: [renamed] }).rows).toContainEqual(expect.objectContaining({ type: "group", group: "shelf", shelf: "working" }));
  });
});
