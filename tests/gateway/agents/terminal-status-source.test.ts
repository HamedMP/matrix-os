import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { createInboxService, type InboxService } from "../../../packages/gateway/src/agents/inbox-service.js";
import { createTerminalStatusInboxSource } from "../../../packages/gateway/src/agents/sources/terminal-status.js";
import { createTerminalEventHub } from "../../../packages/gateway/src/terminal-agent/events.js";
import { createAgentsTestDb, OWNER } from "./support.js";

/** A terminal runtime with one workspace whose tabs and statuses the test changes. */
function fakeRuntime() {
  const tabs = new Map<string, { status: "running" | "exited"; exitCode?: number; name: string }>();
  const statuses = new Map<string, { status: "idle" | "working" | "done" | "blocked" | "error"; message?: string }>();
  return {
    tabs, statuses,
    runtime: {
      async listWorkspaces() {
        return [{ id: "w1", scope: "main", tabs: [...tabs].map(([id, tab]) => ({
          id, name: tab.name, cwd: "/home/matrix", status: tab.status, exitCode: tab.exitCode ?? null,
          accessScope: "owner", updatedAt: "2026-12-08T01:00:00.000Z",
        })) }];
      },
      async listAgentStatuses() {
        return [...statuses].map(([tabId, entry]) => ({ ref: { workspaceId: "w1", tabId }, ...entry, reportedAt: new Date().toISOString(), source: "hook" }));
      },
    },
  };
}

describe("terminal status inbox source", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let inbox: InboxService;
  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    await bootstrapAgentsDatabase(fixture.db);
    inbox = createInboxService({ db: fixture.db });
  });
  afterEach(async () => { await fixture.close(); });

  it("turns blocked, error and done into items, and resolves them when the agent moves on", async () => {
    const fake = fakeRuntime();
    fake.tabs.set("t1", { status: "running", name: "ux-pass" });
    fake.tabs.set("t2", { status: "running", name: "lint" });
    fake.statuses.set("t1", { status: "blocked", message: "wants to push" });
    const hub = createTerminalEventHub({ runtime: fake.runtime as never, status: { list: async () => new Map((await fake.runtime.listAgentStatuses()).map((entry) => [`w1:${entry.ref.tabId}`, entry])) } as never, pollMs: 10_000 });
    const source = createTerminalStatusInboxSource({ hub, inbox, ownerId: OWNER, computerId: "main" });
    source.start();
    await hub.tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    let items = (await inbox.list(OWNER, { filter: "all", limit: 50 })).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "question", title: "ux-pass", preview: "wants to push", computerId: "main", target: { kind: "terminal", workspaceId: "w1", tabId: "t1" } });

    fake.statuses.set("t1", { status: "working" });
    fake.statuses.set("t2", { status: "error", message: "lint failed" });
    await hub.tick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    items = (await inbox.list(OWNER, { filter: "all", limit: 50 })).items;
    expect(items.map((item) => [item.title, item.kind])).toEqual([["lint", "failed"]]);
    await source.close();
    hub.shutdown();
  });
});

// Fault detected: a blocked Claude tab with a structured approval shows two Activity items
// (the terminal's "blocked" and the approval), so the person answers twice or misses one.
describe("terminal status vs structured approvals: one item per blocked tab", () => {
  it("an approval replaces the tab's blocked item, and blocked updates do not bring it back", async () => {
    const { createApprovalsService } = await import("../../../packages/gateway/src/agents/approvals-service.js");
    const fixture = await createAgentsTestDb();
    try {
      await bootstrapAgentsDatabase(fixture.db);
      const inbox = createInboxService({ db: fixture.db });
      const approvals = createApprovalsService({ db: fixture.db, inbox, computerId: "main" });
      const fake = fakeRuntime();
      fake.tabs.set("t1", { status: "running", name: "fix-ci" });
      fake.statuses.set("t1", { status: "blocked", message: "Bash: git push" });
      const hub = createTerminalEventHub({ runtime: fake.runtime as never, status: { list: async () => new Map((await fake.runtime.listAgentStatuses()).map((entry) => [`w1:${entry.ref.tabId}`, entry])) } as never, pollMs: 10_000 });
      const source = createTerminalStatusInboxSource({ hub, inbox, ownerId: OWNER, computerId: "main", hasOpenApproval: (ref) => approvals.hasOpenItemForTab(OWNER, ref) });
      source.start();
      await hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await inbox.list(OWNER, { filter: "all", limit: 50 })).items.map((item) => item.source)).toEqual(["terminal"]);

      await approvals.register(OWNER, { workspaceId: "w1", tabId: "t1", title: "fix-ci" }, {
        caller: { sessionName: `matrix-w-${"1".repeat(32)}`, paneId: "1" }, harness: "claude", requestId: "req-1", sessionGeneration: "gen-1",
        actionSummary: "Bash: git push", actionDigest: "a".repeat(64),
      });
      expect((await inbox.list(OWNER, { filter: "all", limit: 50 })).items.map((item) => item.source)).toEqual(["approval"]);

      fake.statuses.set("t1", { status: "blocked", message: "Bash: git push --force" });
      await hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await inbox.list(OWNER, { filter: "all", limit: 50 })).items.map((item) => item.source)).toEqual(["approval"]);
      await source.close();
      approvals.close();
    } finally {
      await fixture.close();
    }
  });
});
