import { afterEach, describe, expect, it, vi } from "vitest";
import type { FactoryRelayMessageOf } from "@matrix-os/contracts/factory";
import { createControlTowerMessages, createControlTowerThreadAdapter } from "../../../../packages/gateway/src/factory/threads/adapters/control-tower.js";
import {
  createGithubCommentPoster, createGithubThreadAdapter, createGithubThreadIntake, isOnlyQuestion,
} from "../../../../packages/gateway/src/factory/threads/adapters/github.js";
import { createFactoryMembership } from "../../../../packages/gateway/src/factory/threads/membership.js";
import { projectGithubPayload } from "../../../../packages/platform/src/factory/github-webhook.js";
import { createThreadsFixture, type ThreadsFixture } from "./helpers.js";

const REPO = "HamedMP/matrix-os";
const registry = {
  getFactory: async () => ({
    id: "matrix-os", version: 1, content: "",
    definition: { repo: REPO, stages: [{ id: "implement" }, { id: "review" }, { id: "ship" }] },
  }),
} as never;

const membership = createFactoryMembership({
  isProjectMember: async (_projectId, userId) => userId === "user_nima",
  userForGithubLogin: async (login) => (login === "nima-gh" ? "user_nima" : null),
  displayName: async () => "Nima",
}, () => undefined);

let delivery = 0;
const github = (event: FactoryRelayMessageOf<"github.event">["event"], payload: Record<string, unknown>, deliveryId = `d-${++delivery}`): FactoryRelayMessageOf<"github.event"> => ({
  type: "github.event", deliveryId, event, repo: REPO, receivedAt: "2026-11-29T10:00:00.000Z", payload,
});
// `authorMember`: the platform found current write access on the repo; a linked login only maps to its person then.
const review = (id: number, body: string, login = "nima-gh", type = "User") => github("pull_request_review", {
  action: "submitted", pull_request: { number: 42 }, review: { id, body, state: "changes_requested", user: { login, type } }, authorMember: type === "User",
});

describe("GitHub thread adapter", () => {
  let fx: ThreadsFixture;
  afterEach(async () => {
    await fx?.threads.stop();
    await fx?.destroy();
  });

  async function setup(stage: "ship" | "review" = "ship") {
    fx = await createThreadsFixture();
    fx.run = await fx.store.updateRun(fx.run.id, Number(fx.run.revision), { prNumber: 42, currentStage: stage, status: stage === "ship" ? "waiting_human" : "running" });
    const onPrEvent = vi.fn(async () => undefined);
    const intake = createGithubThreadIntake({
      store: fx.store, db: fx.db, threads: fx.threads, registry, membership, appLogins: ["matrix-factory[bot]"],
      coordinator: () => ({ requestRework: fx.coordinator.requestRework, onPrEvent }), log: () => undefined,
    });
    return { intake, onPrEvent };
  }

  it("turns a member's review comment at the ship gate into rework, not a respond step", async () => {
    const { intake } = await setup();
    expect(await intake.handle(review(7001, "Please rename `flag` to `enabled`."))).toEqual({ status: 200, body: { ok: true } });
    expect(fx.coordinator.requestRework).toHaveBeenCalledWith(fx.run.id, {
      reason: "pr_comment", messages: [{ authorName: "Nima", body: "Please rename `flag` to `enabled`.", channel: "github" }],
    });
    const [message] = await fx.store.listMessages(fx.threadId);
    expect(message).toMatchObject({ channel: "github", author: "user:user_nima", member: true, agent_delivery: "handled", source_id: "review:7001" });
    await fx.delivery.stop();
    expect(fx.relay.sent).toHaveLength(0);
  });

  /** What the platform webhook relays: its projection of the raw GitHub payload plus the author's repo permission. */
  const relayed = (event: "pull_request_review" | "issue_comment" | "pull_request" | "check_suite", raw: Record<string, unknown>, permission: string | null = null) => {
    const payload = projectGithubPayload(event, raw);
    if (event === "pull_request_review" || event === "issue_comment") {
      payload.authorPermission = permission;
      payload.authorMember = ["write", "maintain", "admin"].includes(permission ?? "");
    }
    return github(event, payload);
  };
  const rawReview = (id: number, body: string, login: string, type = "User") => ({
    action: "submitted", pull_request: { number: 42, user: { login: "matrix-factory[bot]" } }, review: { id, body, state: "commented", user: { login, type } },
  });

  // Fault detected: PR comment authors were never mapped to Matrix users, so a collaborator's rename request at the ship gate was refused.
  it("lets a commenter with write permission on the repo rework the PR at the ship gate", async () => {
    const { intake } = await setup();
    await intake.handle(relayed("pull_request_review", rawReview(7101, "Please rename `flag` to `enabled`.", "lin-gh"), "write"));
    expect(fx.coordinator.requestRework).toHaveBeenCalledWith(fx.run.id, {
      reason: "pr_comment", messages: [{ authorName: "lin-gh", body: "Please rename `flag` to `enabled`.", channel: "github" }],
    });
    const [message] = await fx.store.listMessages(fx.threadId);
    expect(message).toMatchObject({ author: "external:github:lin-gh", member: true, source_id: "review:7101" });
  });

  it("keeps read-only commenters and bots claiming write as non-members, and reads PR events in the relayed shape", async () => {
    const { intake, onPrEvent } = await setup();
    await intake.handle(relayed("pull_request_review", rawReview(7102, "Please rename it.", "reader-gh"), "read"));
    await intake.handle(relayed("pull_request_review", rawReview(7103, "Please rename it.", "helper[bot]", "Bot"), "write"));
    expect(fx.coordinator.requestRework).not.toHaveBeenCalled();
    const messages = await fx.store.listMessages(fx.threadId);
    expect(messages.map((message) => [message.author, message.member])).toEqual([["external:github:reader-gh", false]]);
    await intake.handle(relayed("pull_request", { action: "closed", pull_request: { number: 42, merged: true } }));
    expect(onPrEvent).toHaveBeenCalledWith({ repo: REPO, prNumber: 42, action: "merged" });
    await intake.handle(relayed("check_suite", { action: "completed", check_suite: { pull_requests: [{ number: 42 }] } }));
    expect(onPrEvent).toHaveBeenLastCalledWith({ repo: REPO, prNumber: 42, action: "checks_completed" });
  });

  it("sends a question-only comment to the agent instead of forcing rework", async () => {
    const { intake } = await setup();
    await intake.handle(github("pull_request_review_comment", { action: "created", pull_request: { number: 42 }, comment: { id: 81, body: "Why is this async?", user: { login: "nima-gh" } }, authorMember: true }));
    expect(fx.coordinator.requestRework).not.toHaveBeenCalled();
    expect((await fx.store.listMessages(fx.threadId))[0]?.agent_delivery).not.toBe("handled");
    expect(isOnlyQuestion("Should this use the toggle?")).toBe(false);
  });

  it("drops the app's own comments, dedupes redeliveries and labels non-members", async () => {
    const { intake } = await setup();
    await intake.handle(review(7002, "Factory summary", "matrix-factory[bot]", "Bot"));
    const comment = github("issue_comment", { action: "created", issue: { number: 42, pull_request: {} }, comment: { id: 91, body: "/stop", user: { login: "stranger" } } }, "same-delivery");
    await intake.handle(comment);
    await intake.handle(comment);
    const messages = await fx.store.listMessages(fx.threadId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ author: "external:github:stranger", member: false, command: null });
    expect(fx.coordinator.applyCommand).not.toHaveBeenCalled();
    expect(fx.coordinator.requestRework).not.toHaveBeenCalled();
  });

  it("ignores comments on PRs of other repos and hands PR changes to the coordinator", async () => {
    const { intake, onPrEvent } = await setup();
    await intake.handle({ ...review(7003, "Rename it"), repo: "someone/else" });
    expect(await fx.store.listMessages(fx.threadId)).toHaveLength(0);
    await intake.handle(github("pull_request", { action: "closed", pull_request: { number: 42, merged: true } }));
    expect(onPrEvent).toHaveBeenCalledWith({ repo: REPO, prNumber: 42, action: "merged" });
    await intake.handle(github("check_suite", { action: "completed", check_suite: { pull_requests: [{ number: 42 }] } }));
    expect(onPrEvent).toHaveBeenLastCalledWith({ repo: REPO, prNumber: 42, action: "checks_completed" });
  });

  it("posts replies to GitHub messages as PR comments and nothing else", async () => {
    const { intake } = await setup("review");
    const postComment = vi.fn(async () => ({ state: "delivered" as const, externalId: "555" }));
    fx.threads.registerAdapter(createGithubThreadAdapter({ store: fx.store, registry, poster: { postComment } }));
    await intake.handle(review(7004, "Why this name?"));
    const [question] = await fx.store.listMessages(fx.threadId);
    await fx.threads.postFactoryMessage(fx.threadId, "It matches the settings API.", { author: "employee:emp_ada000001", authorName: "Ada", replyToMessageId: question!.id });
    await fx.threads.postFactoryMessage(fx.threadId, "Implement started.", { author: "factory:matrix-os" });
    await fx.threads.idle();
    expect(postComment).toHaveBeenCalledTimes(1);
    expect(postComment).toHaveBeenCalledWith({ repo: REPO, prNumber: 42, body: "**Ada**: It matches the settings API." });
  });
});

describe("GitHub comment poster", () => {
  it("posts with a timeout, retries on 429 and fails on refusals", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const responses = [
      new Response(JSON.stringify({ id: 99 }), { status: 201 }),
      new Response("slow down", { status: 429, headers: { "retry-after": "30" } }),
      new Response("nope", { status: 404 }),
    ];
    const poster = createGithubCommentPoster({
      tokens: { token: async (repo, purpose) => `tok-${repo}-${purpose}` },
      fetchImpl: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return responses.shift()!; }) as never,
      log: () => undefined,
    });
    expect(await poster.postComment({ repo: REPO, prNumber: 42, body: "hi" })).toEqual({ state: "delivered", externalId: "99" });
    expect(calls[0]!.url).toBe("https://api.github.com/repos/HamedMP/matrix-os/issues/42/comments");
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Bearer tok-${REPO}-comment`);
    expect(await poster.postComment({ repo: REPO, prNumber: 42, body: "hi" })).toEqual({ state: "pending", code: "github_unavailable", retryAfterMs: 30_000 });
    expect(await poster.postComment({ repo: REPO, prNumber: 42, body: "hi" })).toEqual({ state: "failed", code: "github_unavailable" });
    expect(await poster.postComment({ repo: "../etc", prNumber: 42, body: "hi" })).toEqual({ state: "failed", code: "invalid_request" });
  });
});

describe("Control Tower messages", () => {
  let fx: ThreadsFixture;
  afterEach(async () => {
    await fx?.threads.stop();
    await fx?.destroy();
  });

  it("posts for callers who may steer the run's project and hides threads from others", async () => {
    fx = await createThreadsFixture();
    fx.threads.registerAdapter(createControlTowerThreadAdapter());
    const messages = createControlTowerMessages({ store: fx.store, threads: fx.threads });
    const caller = { userId: "user_nima", name: "Nima", owner: false, projectIds: ["proj_demo"] };
    const posted = await messages.post({ caller, target: { runId: fx.run.id }, clientMessageId: "req_ct000001", body: "/status" });
    expect(posted.status).toBe(201);
    if (posted.status === 201) expect(posted.body.message).toMatchObject({ author: "user:user_nima", channel: "control_tower", command: "status" });
    expect(fx.coordinator.applyCommand).toHaveBeenCalledWith(fx.run.id, "status", expect.objectContaining({ member: true }), undefined);

    expect((await messages.post({ caller, target: { runId: fx.run.id }, clientMessageId: "req_ct000001", body: "/status" })).status).toBe(200);
    expect(await messages.post({ caller: { ...caller, projectIds: ["proj_other"] }, target: { runId: fx.run.id }, clientMessageId: "req_ct000002", body: "hi" }))
      .toEqual({ status: 404, body: { error: { code: "not_found" } } });
    expect((await messages.post({ caller, target: { threadId: fx.threadId }, clientMessageId: "req_ct000003", body: "x".repeat(9000) })).status).toBe(413);
    const direct = await messages.post({ caller: { userId: "user_owner", owner: true, projectIds: "all" }, target: { employeeId: fx.employeeId }, clientMessageId: "req_ct000004", body: "hello Ada" });
    expect(direct.status).toBe(201);
  });
});
