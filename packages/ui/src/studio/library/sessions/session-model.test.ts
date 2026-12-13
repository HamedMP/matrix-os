import { expect, test } from "vitest";
import type { SidebarRow } from "../../model/session-tree.js";
import { browseSessions, filterSessions, sessionEntries, type InventorySource } from "./session-model.js";
import { compact, formatElapsed, usageFromRuns } from "./usage-model.js";

const rows: SidebarRow[] = [
  { type: "session", key: "agent", terminalKey: "t:local:agent", depth: 0, projectId: "matrix", computerId: "local",
    session: { id: "agent", title: "Fix reconnect", kind: "agent", agent: "claude-code", status: "working", updatedAt: "2026-12-13T11:00:00Z",
      git: { branch: "fix/reconnect", checkout: { root: "/matrix", repositoryRoot: "/matrix", head: "a".repeat(40), githubRepository: null } } } },
  { type: "session", key: "duplicate", terminalKey: "t:local:agent", depth: 0, projectId: "matrix", computerId: "local",
    session: { id: "agent", title: "Duplicate pane", kind: "terminal", status: "idle" } },
  { type: "session", key: "terminal", depth: 0, projectId: "", computerId: "local",
    session: { id: "terminal", title: "Shell", kind: "terminal", status: "idle" } },
  { type: "chat", key: "chat", depth: 0, pinned: false, chat: { id: "chat", title: "Architecture", status: "needs-you", computerId: "local", agent: "codex" } },
];
const source: InventorySource = {
  model: { rows: [], terminalRows: [], inventory: () => rows, sections: [], label: "", count: 0 },
  scopes: {
    Computers: [{ key: "local", scope: { kind: "computer", id: "local" }, label: "This computer" }],
    Projects: [{ key: "matrix", scope: { kind: "project", id: "matrix" }, label: "matrix-os" }],
    Spaces: [{ key: "design", scope: { kind: "space", id: "design" }, label: "Design review", tabs: [
      { key: "t:local:agent", label: "Fix reconnect", status: "working", rows: rows.filter(row => row.type === "session" && row.key === "agent") },
    ] }],
  },
};
const entries = () => sessionEntries(source);

test("groups one row per session by priority and supports the four session views", () => {
  const result = browseSessions(entries(), { view: "All sessions", query: "", status: "", group: "Status", sort: "Recent" });
  expect(result.map(group => [group.label, ...group.entries.map(entry => entry.title)])).toEqual([
    ["Needs you", "Architecture"], ["Working", "Fix reconnect"], ["Idle", "Shell"],
  ]);
  expect(filterSessions(entries(), { view: "Agents" }).map(entry => entry.title)).toEqual(["Fix reconnect"]);
  expect(filterSessions(entries(), { view: "Terminals" }).map(entry => entry.title)).toEqual(["Shell"]);
  expect(filterSessions(entries(), { view: "Chats" }).map(entry => entry.title)).toEqual(["Architecture"]);
});

test("finds sessions by real project, harness and checkout metadata", () => {
  expect(filterSessions(entries(), { query: "claude reconnect matrix-os design", status: "Working" }).map(entry => entry.title)).toEqual(["Fix reconnect"]);
  const result = browseSessions(entries(), { view: "Agents", query: "", status: "", group: "Checkout", sort: "A–Z" });
  expect(result.map(group => group.label)).toEqual(["matrix-os · fix/reconnect · This computer"]);
});

test("usage preserves known zeroes and keeps partial counts unknown", () => {
  const usage = usageFromRuns([
    { inputTokens: 25, outputTokens: 0, elapsedMs: 980, cachedInputTokens: 5 },
    { inputTokens: 10, outputTokens: 4, elapsedMs: 1000 },
  ]);
  expect(usage).toEqual({ inputTokens: 35, outputTokens: 4, cachedInputTokens: undefined, totalTokens: undefined, elapsedMs: 1980 });
  expect(compact(0)).toBe("0");
  expect(compact(usage.cachedInputTokens)).toBe("—");
  expect(formatElapsed(undefined)).toBe("—");
  expect(formatElapsed(980)).toBe("<1s");
  expect(formatElapsed(7200_000)).toBe("2h 0m");
});
