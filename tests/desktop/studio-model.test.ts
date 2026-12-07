// Studio view model: the sidebar shows each live terminal under the right
// project, counts agent attention correctly, and tab shortcuts land on the
// intended tab. Faults caught: terminals filed under the wrong project or
// duplicated, exited terminals counted, shortcuts wrapping off the end.
import { describe, expect, it } from "vitest";
import type { ShellSessionSummary } from "../../desktop/src/renderer/src/stores/shell-sessions";
import {
  ago,
  countStatuses,
  groupSessionsByProject,
  resolveStudioShortcut,
  sessionTitle,
} from "../../desktop/src/renderer/src/features/studio/studio-model";
import { parseStudioLayout, DEFAULT_STUDIO_LAYOUT } from "../../desktop/src/renderer/src/stores/studio-layout";

function session(name: string, patch: Partial<ShellSessionSummary> = {}): ShellSessionSummary {
  return { name, workspaceId: "w", tabId: name, revision: 1, workspaceRevision: 1, cwd: `/home/matrix/${name}`, ...patch };
}

const key = (k: string, mods: Partial<{ metaKey: boolean; shiftKey: boolean; altKey: boolean; ctrlKey: boolean }> = {}) => ({
  key: k, metaKey: true, shiftKey: false, altKey: false, ctrlKey: false, ...mods,
});

describe("groupSessionsByProject", () => {
  const projects = [
    { id: "p1", slug: "alpha", name: "Alpha" },
    { id: "p2", slug: "beta", name: "Beta" },
    { slug: "gamma", name: "Gamma" },
  ];

  it("files terminals under their project by id or slug, the rest under Home first", () => {
    const groups = groupSessionsByProject(projects, [
      session("a", { projectId: "p2", visualStatus: "running" }),
      session("b", { projectId: "gamma", agentVisualStatus: "waiting" }),
      session("c", { projectId: "missing" }),
      session("d"),
    ]);
    expect(groups.map((g) => g.name)).toEqual(["Home", "Beta", "Gamma", "Alpha"]);
    expect(groups[0]!.sessions.map((s) => s.name).sort()).toEqual(["c", "d"]);
    expect(groups[1]).toMatchObject({ working: 1, waiting: 0 });
    expect(groups[2]).toMatchObject({ working: 0, waiting: 1 });
  });

  it("hides exited terminals and an empty Home, and filters by query", () => {
    const groups = groupSessionsByProject(projects, [session("old", { status: "exited" })]);
    expect(groups.map((g) => g.key)).toEqual(["p1", "p2", "gamma"]);
    const filtered = groupSessionsByProject(projects, [session("api-server", { projectId: "p1" }), session("web", { projectId: "p1" })], "API");
    expect(filtered.map((g) => g.name)).toEqual(["Alpha"]);
    expect(filtered[0]!.sessions.map((s) => s.name)).toEqual(["api-server"]);
  });
});

describe("status and labels", () => {
  it("counts live terminals and agent attention, preferring the live agent status", () => {
    expect(countStatuses([
      session("a", { visualStatus: "idle", agentVisualStatus: "running" }),
      session("b", { visualStatus: "waiting" }),
      session("c", { status: "exited", visualStatus: "running" }),
    ])).toEqual({ total: 2, working: 1, waiting: 1 });
  });

  it("names generic shells after their folder", () => {
    expect(sessionTitle(session("zsh", { cwd: "/home/matrix/projects/site/" }))).toBe("site");
    expect(sessionTitle(session("deploy"))).toBe("deploy");
    expect(sessionTitle(session("bash", { subtitle: "Fix login" }))).toBe("Fix login");
  });

  it("formats compact ages", () => {
    const now = Date.parse("2026-12-07T12:00:00Z");
    expect(ago("2026-12-07T11:59:40Z", now)).toBe("now");
    expect(ago("2026-12-07T11:15:00Z", now)).toBe("45m");
    expect(ago("2026-12-07T09:00:00Z", now)).toBe("3h");
    expect(ago("2026-12-04T12:00:00Z", now)).toBe("3d");
    expect(ago("2026-12-08T12:00:00Z", now)).toBe("");
    expect(ago(undefined, now)).toBe("");
  });
});

describe("resolveStudioShortcut", () => {
  const tabs = ["t1", "t2", "t3"];

  it("jumps by number, with 9 meaning the last tab", () => {
    expect(resolveStudioShortcut(key("2"), tabs, "t1")).toEqual({ type: "focus-tab", tabId: "t2" });
    expect(resolveStudioShortcut(key("9"), tabs, "t1")).toEqual({ type: "focus-tab", tabId: "t3" });
    expect(resolveStudioShortcut(key("5"), tabs, "t1")).toBeNull();
  });

  it("cycles with Cmd+Shift+brackets and wraps", () => {
    expect(resolveStudioShortcut(key("]", { shiftKey: true }), tabs, "t3")).toEqual({ type: "focus-tab", tabId: "t1" });
    expect(resolveStudioShortcut(key("{", { shiftKey: true }), tabs, "t1")).toEqual({ type: "focus-tab", tabId: "t3" });
    expect(resolveStudioShortcut(key("]", { shiftKey: true }), ["t1"], "t1")).toBeNull();
  });

  it("toggles panels and ignores non-Cmd chords", () => {
    expect(resolveStudioShortcut(key("b"), tabs, "t1")).toEqual({ type: "toggle-sidebar" });
    expect(resolveStudioShortcut(key("b", { altKey: true }), tabs, "t1")).toEqual({ type: "toggle-right-panel" });
    expect(resolveStudioShortcut(key("∫", { altKey: true }), tabs, "t1")).toEqual({ type: "toggle-right-panel" });
    expect(resolveStudioShortcut(key("1", { metaKey: false, ctrlKey: true }), tabs, "t1")).toBeNull();
  });
});

describe("parseStudioLayout", () => {
  it("restores saved panel state and falls back on bad data", () => {
    expect(parseStudioLayout(JSON.stringify({ sidebarOpen: false, rightPanelOpen: true }))).toEqual({ sidebarOpen: false, rightPanelOpen: true });
    expect(parseStudioLayout(JSON.stringify({ sidebarOpen: "no" }))).toEqual(DEFAULT_STUDIO_LAYOUT);
    expect(parseStudioLayout("{not json")).toEqual(DEFAULT_STUDIO_LAYOUT);
    expect(parseStudioLayout(null)).toEqual(DEFAULT_STUDIO_LAYOUT);
  });
});

describe("tab history", () => {
  it("goes back and forward, dropping forward entries after a new visit and skipping closed tabs", async () => {
    const { visitTab, stepTabHistory, EMPTY_TAB_HISTORY } = await import("../../desktop/src/renderer/src/features/studio/studio-model");
    let h = ["a", "b", "c"].reduce(visitTab, EMPTY_TAB_HISTORY);
    const back = stepTabHistory(h, -1, ["a", "c"])!;
    expect(back.entries[back.index]).toBe("a");
    expect(stepTabHistory(back, 1, ["a", "c"])!.index).toBe(2);
    h = visitTab(back, "d");
    expect(h.entries).toEqual(["a", "d"]);
    expect(visitTab(h, "d")).toBe(h);
    expect(stepTabHistory(h, 1, ["a", "d"])).toBeNull();
  });

  it("gives each project a stable badge hue", async () => {
    const { projectBadgeHue } = await import("../../desktop/src/renderer/src/features/studio/studio-model");
    expect(projectBadgeHue("matrix-os")).toBe(projectBadgeHue("matrix-os"));
    expect(projectBadgeHue("matrix-os")).toBeGreaterThanOrEqual(0);
    expect(projectBadgeHue("matrix-os")).toBeLessThan(360);
    expect(projectBadgeHue("kiki")).not.toBe(projectBadgeHue("matrix-os"));
  });
});

describe("groupSettingsSections", () => {
  it("groups in first-seen order, hides unavailable sections and filters by label or group", async () => {
    const { groupSettingsSections } = await import("../../desktop/src/renderer/src/features/studio/studio-model");
    const sections = [
      { id: "agents", label: "Agents & providers", group: "AI" },
      { id: "mcps", label: "MCPs", group: "Integrations" },
      { id: "usage", label: "AI usage", group: "AI" },
      { id: "apps", label: "Installed apps", group: "You" },
    ];
    expect(groupSettingsSections(sections, "", ["apps"]).map((g) => [g.group, g.items.map((i) => i.id)]))
      .toEqual([["AI", ["agents", "usage"]], ["Integrations", ["mcps"]]]);
    expect(groupSettingsSections(sections, "usage").map((g) => g.items.map((i) => i.id))).toEqual([["usage"]]);
    expect(groupSettingsSections(sections, "integr").map((g) => g.group)).toEqual(["Integrations"]);
  });
});

describe("toggleKey", () => {
  it("adds and removes a collapsed group key without duplicates", async () => {
    const { toggleKey } = await import("../../desktop/src/renderer/src/features/studio/studio-model");
    expect(toggleKey(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleKey(["a", "b"], "a")).toEqual(["b"]);
  });
});
