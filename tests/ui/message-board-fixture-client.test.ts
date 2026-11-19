import { afterEach, describe, expect, it } from "vitest";
import { MessageBoardError } from "../../packages/ui/src/message-board/client";
import { createFixtureMessageBoardClient, type FixtureMessageBoard } from "../../packages/ui/src/message-board/fixture-client";
import type { BoardEvent } from "../../packages/ui/src/message-board/types";

const NOW = Date.parse("2026-11-19T14:00:00.000Z");
let fixture: FixtureMessageBoard;
let nowMs = NOW;

function make(options: Parameters<typeof createFixtureMessageBoardClient>[0] = {}) {
  nowMs = NOW;
  fixture = createFixtureMessageBoardClient({ latencyMs: 0, liveAgentIntervalMs: 0, now: () => nowMs, ...options });
  return fixture.client;
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "resolved";
  } catch (error) {
    if (error instanceof MessageBoardError) return error.reason;
    throw error;
  }
}

afterEach(() => fixture?.dispose());

describe("fixture message board client", () => {
  it("seeds a General board with every task state, watchers and schedules", async () => {
    const client = make();
    const boards = await client.listBoards();
    expect(boards.map((board) => board.name)).toEqual(["General", "Team"]);
    const threads = await client.listThreads("General", "*");
    expect(new Set(threads.flatMap((thread) => thread.task ? [thread.task.state] : []))).toEqual(
      new Set(["waiting", "ready", "claimed", "blocked", "completed", "failed", "canceled"]),
    );
    expect(threads.length).toBeGreaterThanOrEqual(15);
    expect((await client.listWatchers("General"))).toHaveLength(2);
    expect((await client.listSchedules("General"))).toHaveLength(2);
    const channels = await client.listChannels("General");
    expect(channels.map((channel) => channel.path)).toContain("security/findings");
    expect(channels.find((channel) => channel.path === "dev")!.unread).toBeGreaterThan(0);
  });

  it("lists a subtree and marks a thread read", async () => {
    const client = make();
    const security = await client.listThreads("General", "security/");
    expect(new Set(security.map((thread) => thread.root.channel))).toEqual(new Set(["security/findings", "security/triage"]));
    const unread = security.find((thread) => thread.unread)!;
    await client.markRead("General", unread.root.id);
    const after = await client.listThreads("General", "security/");
    expect(after.find((thread) => thread.root.id === unread.root.id)!.unread).toBe(false);
  });

  it("posts a task, emits ordered events and creates new channels on first post", async () => {
    const client = make();
    const events: BoardEvent[] = [];
    const unsubscribe = client.subscribe("General", (event) => events.push(event));
    const root = await client.post("General", { channel: "ops/oncall", text: "Page rotation", task: {} });
    unsubscribe();
    await client.reply("General", root.id, { text: "not seen" });
    expect(events.map((event) => event.type)).toEqual(["channel.created", "message.posted", "task.created"]);
    expect(Number(events[2]!.cursor)).toBeGreaterThan(Number(events[0]!.cursor));
    expect((await client.getThread("General", root.id)).task!.state).toBe("ready");
    expect(await reason(client.post("General", { channel: "Bad Path", text: "x" }))).toBe("invalid_input");
  });

  it("claims for the viewer with a lease and refuses a second claim", async () => {
    const client = make();
    await client.claimTask("General", "msg_node_bump");
    const thread = await client.getThread("General", "msg_node_bump");
    expect(thread.task!.state).toBe("claimed");
    expect(thread.task!.holder!.id).toBe("user:owner");
    expect(Date.parse(thread.task!.leaseUntil!)).toBe(NOW + 5 * 60_000);
    expect(await reason(client.claimTask("General", "msg_node_bump"))).toBe("task_claimed");
    expect(await reason(client.claimTask("General", "msg_token_rotate"))).toBe("task_assigned");
    expect(await reason(client.completeTask("General", "msg_login_flake"))).toBe("claim_not_held");
  });

  it("returns an expired claim to ready and readies dependents when a prerequisite completes", async () => {
    const client = make();
    const events: string[] = [];
    client.subscribe("General", (event) => events.push(`${event.type}:${event.messageId}`));
    nowMs = NOW + 4 * 60_000 + 1;
    fixture.sweepLeases();
    expect((await client.getThread("General", "msg_login_flake")).task!.state).toBe("ready");
    expect(events).toContain("task.expired:msg_login_flake");

    await client.claimTask("General", "msg_login_flake");
    await client.completeTask("General", "msg_login_flake", "Merged #3501");
    const review = await client.getThread("General", "msg_login_review");
    expect(review.task!.state).toBe("ready");
    expect(review.needs).toEqual([{ id: "msg_login_flake", title: "Fix flaky login test", state: "completed" }]);
    expect(events).toContain("task.ready:msg_login_review");
  });

  it("blocks, unblocks, cancels, reopens and assigns", async () => {
    const client = make();
    await client.unblockTask("General", "msg_disk_usage");
    expect((await client.getThread("General", "msg_disk_usage")).task!.state).toBe("ready");
    await client.blockTask("General", "msg_disk_usage", "Waiting on finance", "needs_input");
    expect((await client.getThread("General", "msg_disk_usage")).task).toMatchObject({ state: "blocked", blockedKind: "needs_input" });
    await client.cancelTask("General", "msg_disk_usage", "Not needed");
    await client.reopenTask("General", "msg_disk_usage");
    expect((await client.getThread("General", "msg_disk_usage")).task!.state).toBe("ready");
    await client.reopenTask("General", "msg_dep_audit");
    await client.assignTask("General", "msg_dep_audit", "fixer");
    expect((await client.getThread("General", "msg_dep_audit")).task!.assignedProfile).toBe("fixer");
    await client.assignTask("General", "msg_dep_audit", null);
    expect((await client.getThread("General", "msg_dep_audit")).task!.assignedProfile).toBeNull();
    expect(await reason(client.assignTask("General", "msg_login_flake", "fixer"))).toBe("task_claimed");
  });

  it("edits and deletes only the viewer's own messages and keeps a tombstone", async () => {
    const client = make();
    expect(await reason(client.edit("General", "msg_node_bump", "x", 1))).toBe("forbidden");
    const edited = await client.edit("General", "msg_viewer_feedback", "Updated", 1);
    expect(edited.revision).toBe(2);
    expect(await reason(client.edit("General", "msg_viewer_feedback", "Stale", 1))).toBe("revision_conflict");
    await client.remove("General", "msg_viewer_feedback");
    const thread = await client.getThread("General", "msg_viewer_feedback");
    expect(thread.root.deletedAt).toBeTruthy();
    expect(thread.root.text).toBe("");
    expect(thread.replies).toHaveLength(1);
  });

  it("toggles reactions per actor and refuses reserved labels", async () => {
    const client = make();
    await client.react("General", "msg_node_bump", "👍", true);
    await client.react("General", "msg_node_bump", "👍", true);
    let root = (await client.getThread("General", "msg_node_bump")).root;
    expect(root.reactions).toEqual([{ emoji: "👍", actors: ["user:owner"] }]);
    await client.react("General", "msg_node_bump", "👍", false);
    root = (await client.getThread("General", "msg_node_bump")).root;
    expect(root.reactions).toEqual([]);
    await client.label("General", "msg_node_bump", { set: { pr: "#3600" }, unset: ["kind"] });
    root = (await client.getThread("General", "msg_node_bump")).root;
    expect(root.labels).toEqual({ pr: "#3600" });
    expect(await reason(client.label("General", "msg_node_bump", { set: { "board.task": "done" } }))).toBe("reserved_label");
  });

  it("simulates failures and an empty board", async () => {
    const client = make({ empty: true });
    expect(await client.listChannels("General")).toEqual([]);
    expect(await client.listThreads("General", "*")).toEqual([]);
    fixture.setFailing(true);
    expect(await reason(client.listChannels("General"))).toBe("unavailable");
    fixture.setFailing(false);
    fixture.reset(false);
    expect((await client.listThreads("General", "*")).length).toBeGreaterThan(0);
  });

  it("has the live agent post progress and renew its claim", async () => {
    const client = make();
    const before = await client.getThread("General", "msg_login_flake");
    nowMs = NOW + 60_000;
    fixture.tickLiveAgent();
    const after = await client.getThread("General", "msg_login_flake");
    expect(after.replies.length).toBe(before.replies.length + 1);
    expect(after.replies.at(-1)!.by.profile).toBe("fixer");
    expect(Date.parse(after.task!.leaseUntil!)).toBe(nowMs + 5 * 60_000);
  });

  it("pauses and resumes watchers and cancels schedules", async () => {
    const client = make();
    await client.setWatcherEnabled("General", "wat_incident", false);
    expect((await client.listWatchers("General")).find((watcher) => watcher.id === "wat_incident")!.enabled).toBe(false);
    await client.cancelSchedule("General", "sch_ci_check");
    expect((await client.listSchedules("General")).map((schedule) => schedule.id)).toEqual(["sch_weekly"]);
  });
});
