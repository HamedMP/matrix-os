import { afterEach, expect, it } from "vitest";
import { newFactoryId } from "@matrix-os/contracts/factory";
import { createGithubThreadIntake } from "../../../../packages/gateway/src/factory/threads/adapters/github.js";
import { createFactoryMembership } from "../../../../packages/gateway/src/factory/threads/membership.js";
import { claimInput } from "../store/helpers.js";
import { createThreadsFixture, type ThreadsFixture } from "./helpers.js";

const REPO = "HamedMP/matrix-os";
// Every factory claims this repo, so only the PR URL tells the runs apart.
const registry = { getFactory: async () => ({ id: "matrix-os", version: 1, content: "", definition: { repo: REPO, stages: [{ id: "implement" }] } }) } as never;
const membership = createFactoryMembership({ isProjectMember: async () => false, userForGithubLogin: async () => null, displayName: async () => null }, () => undefined);

let fx: ThreadsFixture;
afterEach(async () => {
  await fx?.threads.stop();
  await fx?.destroy();
});

// Fault detected: newer runs for the same PR number in other repos hid this repo's run, and its comments were dropped.
it("finds this repo's run for a PR number that newer runs in other repos share", async () => {
  fx = await createThreadsFixture();
  await fx.store.updateRun(fx.run.id, Number(fx.run.revision), { prNumber: 42, prUrl: `https://github.com/${REPO}/pull/42` });
  const card = await fx.card("task_card00002");
  const other = await fx.store.claimRun(claimInput(card.id, card.revision, newFactoryId("run")));
  await fx.store.updateRun(other.id, Number(other.revision), { prNumber: 42, prUrl: "https://github.com/someone/else/pull/42" });
  const intake = createGithubThreadIntake({
    store: fx.store, db: fx.db, threads: fx.threads, registry, membership, appLogins: [], coordinator: () => null, log: () => undefined,
  });
  await intake.handle({
    type: "github.event", deliveryId: "d-1", event: "issue_comment", repo: REPO, receivedAt: "2026-11-29T10:00:00.000Z",
    payload: { action: "created", issue: { number: 42, pull_request: {} }, comment: { id: 91, body: "looks off", user: { login: "stranger" } } },
  });
  expect((await fx.store.listMessages(fx.threadId)).map((message) => message.body)).toEqual(["looks off"]);
});
