import { expect, it } from "vitest";
import { input, ready, setup } from "./claude-native-session-fixture.js";

// ENG-771: a retained native Claude child belongs to one Claude instance and profile generation.
// Fault caught: a turn for another account, or for a re-signed-in profile, reusing a live child
// (and its native session) that was started with the earlier account's credentials.
const work = { instanceId: "claude_code_work", generation: 1 };

async function retained(profile: typeof work | undefined) {
  const world = setup();
  const first = world.turn(input(), profile ? { profile } : {}); await ready();
  world.children[0]!.createJob(); world.children[0]!.result(); await first.promise;
  return world;
}
const resumed = () => ({ ...input("run_2"), resumeState: { sessionId: "native_1" } });

it("reuses a retained child only for the same instance and generation", async () => {
  const { children, turn, spawnFn } = await retained(work);
  const next = turn(resumed(), { profile: { ...work } }); await ready();
  expect(spawnFn).toHaveBeenCalledOnce();
  children[0]!.result(); await next.promise;
});

it.each([
  ["a new profile generation", { ...work, generation: 2 }],
  ["another Claude instance", { instanceId: "claude_code_personal", generation: 1 }],
  ["the shared login", undefined],
])("retires the retained child before a turn for %s", async (_case, profile) => {
  const { children, turn, spawnFn } = await retained(work);
  const next = turn(resumed(), profile ? { profile } : {}); await ready();
  expect(children[0]!.kill).toHaveBeenCalledOnce();
  expect(spawnFn).toHaveBeenCalledTimes(2);
  children[1]!.result(); await next.promise;
});

it("never reports a retained build to a turn of another instance or generation", async () => {
  const { pool } = await retained(work);
  const reuse = (profile?: typeof work) => pool.retainedVersion({ input: resumed(), sourceFingerprint: "source_a", schedulingAllowed: true,
    ...(profile ? { profile } : {}) });
  expect(reuse(work)).toBe("2.1.317");
  expect(reuse({ ...work, generation: 2 })).toBeUndefined();
  expect(reuse()).toBeUndefined();
});

it("keeps a shared-login child reusable by shared-login turns", async () => {
  const { children, turn, spawnFn } = await retained(undefined);
  const next = turn(resumed()); await ready();
  expect(spawnFn).toHaveBeenCalledOnce();
  children[0]!.result(); await next.promise;
});
