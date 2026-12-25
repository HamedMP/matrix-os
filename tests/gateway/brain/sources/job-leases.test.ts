import { afterEach, describe, expect, it } from "vitest";
import { bootstrapBrainDatabase } from "../../../../packages/gateway/src/brain/migrations.js";
import { claimSourceJob, releaseSourceJob } from "../../../../packages/gateway/src/brain/sources/job-leases.js";
import { createBrainDb, OWNER } from "../brain-test-support.js";

describe("Brain source lease", () => {
  let store: Awaited<ReturnType<typeof createBrainDb>>;
  afterEach(async () => { await store?.destroy(); });

  it("only lets one worker take over an expired lease at an observed revision", async () => {
    store = await createBrainDb();
    await bootstrapBrainDatabase(store.db);
    const at = new Date();
    const { id } = await store.db.insertInto("brain_sources")
      .values({ scope_id: OWNER, scope_kind: "personal", kind: "gmail" }).returning("id").executeTakeFirstOrThrow();
    await store.db.insertInto("brain_source_jobs").values({
      source_id: id, started_at: at, progressed_at: at, lease_until: new Date(0),
    }).execute();
    const [a, b] = await Promise.all([claimSourceJob(store.db, id, 1, at), claimSourceJob(store.db, id, 1, at)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const first = (a ?? b)!;
    expect(await claimSourceJob(store.db, id, first.revision, at)).toBeUndefined();
    const second = await claimSourceJob(store.db, id, first.revision, new Date(at.getTime() + 60_001));
    expect(second?.revision).toBe(first.revision + 1);
    await releaseSourceJob(store.db, first);
    expect((await store.db.selectFrom("brain_source_jobs").select("lease_until").executeTakeFirst())?.lease_until).not.toBeNull();
  });
});
