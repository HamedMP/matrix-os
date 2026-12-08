import fc from "fast-check";

import type { StudioComputer, StudioSession, SummaryState } from "../../lib/studio/model";
import { SESSION_PAGE_SIZE, filterCounts, filterLabel, groupSessions, sessionKey } from "../../lib/studio/sessions";
import { SESSION_PREFS_CAP, toggled } from "../../lib/studio/session-prefs";

const main: StudioComputer = { id: "a:primary", handle: "a", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "x" };
const mac: StudioComputer = { id: "a:mac", handle: "a", slot: "mac", label: "This Mac", kind: "owned", availability: "available", baseUrl: "y" };

const row = (id: string, over: Partial<StudioSession> = {}): StudioSession => ({ id, computerId: main.id, kind: "terminal", name: id, status: "idle", ...over });
const ok = (computerId: string, sessions: StudioSession[]): SummaryState => ({ kind: "ok", summary: { computerId, running: 0, needsYou: 0, sessions, asOf: 0 } });
const noPrefs = { pinned: new Set<string>(), archived: new Set<string>() };

describe("Studio session rows (MB-S2)", () => {
  it("groups per computer for All, needs-you and working first", () => {
    const sections = groupSessions({
      computers: [main, mac],
      states: {
        [main.id]: ok(main.id, [row("dev", { status: "idle" }), row("fix-ci", { status: "working" }), row("ux", { status: "needs_you" }), row("old", { status: "done" })]),
        [mac.id]: ok(mac.id, [row("docs", { computerId: mac.id, status: "working" })]),
      },
      selection: "all", filter: "all", prefs: noPrefs,
    });
    expect(sections.map((s) => s.title)).toEqual(["Main computer · 4", "This Mac · 1"]);
    expect(sections[0]!.data.map((r) => r.id)).toEqual(["ux", "fix-ci", "dev", "old"]);
  });

  it("groups one computer by project, then the rest", () => {
    const sections = groupSessions({
      computers: [main, mac],
      states: { [main.id]: ok(main.id, [row("a", { project: "site" }), row("b", { project: "matrix-os" }), row("c", { kind: "chat" })]) },
      selection: main.id, filter: "all", prefs: noPrefs,
    });
    expect(sections.map((s) => s.title)).toEqual(["matrix-os · 1", "site · 1", "Other · 1"]);
  });

  it("gives a loading or failing computer its own section state, never an empty list", () => {
    const sections = groupSessions({
      computers: [main, mac], states: { [main.id]: { kind: "error" } }, selection: "all", filter: "all", prefs: noPrefs,
    });
    expect(sections.map((s) => [s.computerId, s.state])).toEqual([[main.id, "error"], [mac.id, "loading"]]);
  });

  it("leaves archived rows out and puts pinned rows first", () => {
    const sections = groupSessions({
      computers: [main],
      states: { [main.id]: ok(main.id, [row("a", { status: "needs_you" }), row("b"), row("c")]) },
      selection: "all", filter: "all",
      prefs: { pinned: new Set([sessionKey(row("c"))]), archived: new Set([sessionKey(row("b"))]) },
    });
    expect(sections[0]!.data.map((r) => r.id)).toEqual(["c", "a"]);
  });

  it("pages 50 rows at a time", () => {
    const many = Array.from({ length: 120 }, (_, i) => row(`s${i}`));
    const [first] = groupSessions({ computers: [main], states: { [main.id]: ok(main.id, many) }, selection: "all", filter: "all", prefs: noPrefs });
    expect(first!.data).toHaveLength(SESSION_PAGE_SIZE);
    expect(first!.hiddenCount).toBe(70);
    const [second] = groupSessions({ computers: [main], states: { [main.id]: ok(main.id, many) }, selection: "all", filter: "all", prefs: noPrefs, pages: { [main.id]: 3 } });
    expect(second!.hiddenCount).toBe(0);
  });

  it("filters never invent rows and the counts match the filter", () => {
    const statuses = ["working", "needs_you", "done", "failed", "idle"] as const;
    fc.assert(fc.property(fc.array(fc.constantFrom(...statuses), { maxLength: 40 }), (list) => {
      const sessions = list.map((status, i) => row(`r${i}`, { status }));
      const counts = filterCounts(sessions);
      for (const filter of ["needs_you", "working", "done"] as const) {
        const [section] = groupSessions({ computers: [main], states: { [main.id]: ok(main.id, sessions) }, selection: "all", filter, prefs: noPrefs });
        if (section!.data.length !== counts[filter]) return false;
      }
      return true;
    }));
    expect(filterLabel("needs_you", { needs_you: 2, working: 0, done: 0 })).toBe("Needs you · 2");
    expect(filterLabel("working", { needs_you: 0, working: 0, done: 0 })).toBe("Working");
  });

  it("caps stored pins and archives", () => {
    let list: string[] = [];
    for (let i = 0; i < SESSION_PREFS_CAP + 20; i += 1) list = toggled(list, `k${i}`, true);
    expect(list).toHaveLength(SESSION_PREFS_CAP);
    expect(list.at(-1)).toBe(`k${SESSION_PREFS_CAP + 19}`);
    expect(toggled(list, list[0]!, false)).toHaveLength(SESSION_PREFS_CAP - 1);
  });
});

describe("grace in Studio sections (M2.7, M2.8)", () => {
  it("hides a failed refresh inside the grace window, then shows Reconnecting and Offline with the last rows", () => {
    const base = { computers: [main], selection: "all", filter: "all" as const, prefs: noPrefs };
    const failedNoData = { [main.id]: { kind: "error" } as SummaryState };
    expect(groupSessions({ ...base, states: failedNoData, connection: { [main.id]: "connected" } })[0]!.state).toBe("loading");
    const withRows = { [main.id]: ok(main.id, [row("a", { status: "working" })]) };
    const reconnecting = groupSessions({ ...base, states: withRows, connection: { [main.id]: "reconnecting" } })[0]!;
    expect(reconnecting.state).toBe("reconnecting");
    expect(reconnecting.data.map((r) => [r.id, r.status])).toEqual([["a", "working"]]);
    expect(groupSessions({ ...base, states: withRows, connection: { [main.id]: "offline" } })[0]!.state).toBe("offline");
  });

  it("shows a computer that never answered as Reconnecting, then Offline, matching its card (Greptile #4131)", () => {
    const base = { computers: [main], selection: "all", filter: "all" as const, prefs: noPrefs };
    const failedNoData = { [main.id]: { kind: "error" } as SummaryState };
    expect(groupSessions({ ...base, states: failedNoData, connection: { [main.id]: "reconnecting" } })[0]!.state).toBe("reconnecting");
    expect(groupSessions({ ...base, states: failedNoData, connection: { [main.id]: "offline" } })[0]!.state).toBe("offline");
    // Without connection facts a failure is still an error.
    expect(groupSessions({ ...base, states: failedNoData })[0]!.state).toBe("error");
  });
});
