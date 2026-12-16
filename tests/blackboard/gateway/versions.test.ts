// Spec 2797 → Persistence → Versions; Concurrency. Faults caught: a restore
// that does not reproduce the old view exactly, history being rewritten, an
// unbounded replay, a deleted view showing up, a repeat delete refreshing its
// tombstone, and deleting the view the space opens on.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { sql } from "kysely";
import {
  BlackboardConflictError,
  BlackboardNotFoundError,
  BlackboardRepository,
  BLACKBOARD_SNAPSHOT_EVERY,
} from "../../../packages/gateway/src/blackboard/repository.js";
import { moneyView } from "../fixtures/money-view.js";

const OWNER = "user_a";

function spec() {
  const { id: _id, ...rest } = moneyView();
  return rest;
}

describe("blackboard versions", () => {
  let pglite: InstanceType<typeof KyselyPGlite>;
  let repository: BlackboardRepository;

  beforeEach(async () => {
    pglite = await KyselyPGlite.create();
    repository = new BlackboardRepository(pglite.dialect);
    await repository.bootstrap();
  });

  afterEach(async () => {
    await repository.destroy();
  });

  async function rename(id: string, times: number, from = 1) {
    for (let step = 0; step < times; step += 1) {
      await repository.patchView(OWNER, id, {
        baseRevision: from + step,
        mutationId: `m_${from + step}`,
        ops: [{ op: "replace", path: "/name", value: `Name ${from + step + 1}` }],
        summary: `Rename ${from + step + 1}`,
        author: "owner",
      });
    }
  }

  it("restores an old revision exactly, as a new revision, keeping history", async () => {
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "m_a", ops: [{ op: "remove", path: "/root/children/0" }], summary: "Removed total", author: "kernel" });
    await repository.patchView(OWNER, id, { baseRevision: 2, mutationId: "m_b", ops: [{ op: "replace", path: "/name", value: "Spend" }], summary: "Renamed", author: "owner" });
    const restored = await repository.restoreView(OWNER, id, { revision: 1, mutationId: "m_restore" });
    expect(restored.revision).toBe(4);
    const { view } = await repository.getView(OWNER, id);
    expect({ ...view, id: undefined }).toEqual({ ...spec(), id: undefined, apps: ["money"] });
    expect((await repository.listVersions(OWNER, id, { limit: 10 })).map((version) => version.revision)).toEqual([4, 3, 2, 1]);
  });

  it(`stores a full snapshot every ${BLACKBOARD_SNAPSHOT_EVERY} revisions so restore replays at most that many patches`, async () => {
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await rename(id, BLACKBOARD_SNAPSHOT_EVERY + 5);
    const snapshots = await sql<{ revision: number }>`SELECT revision FROM blackboard_view_version WHERE view_id = ${id} AND snapshot IS NOT NULL ORDER BY revision`.execute(repository.kysely);
    expect(snapshots.rows.map((row) => Number(row.revision))).toEqual([1, BLACKBOARD_SNAPSHOT_EVERY]);
    const at = BLACKBOARD_SNAPSHOT_EVERY + 3;
    const { view: old, replayed } = await repository.getViewAtRevision(OWNER, id, at);
    expect(old.name).toBe(`Name ${at}`);
    expect(replayed).toBeLessThan(BLACKBOARD_SNAPSHOT_EVERY);
  });

  it("undo is a restore of the previous revision", async () => {
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await rename(id, 1);
    await repository.restoreView(OWNER, id, { revision: 1, mutationId: "m_undo" });
    expect((await repository.getView(OWNER, id)).view.name).toBe("Money");
  });

  it("soft-deletes a view, hides it, removes it from the space, and keeps the first tombstone", async () => {
    const keep = await repository.createView(OWNER, { kind: "app", name: "Home", spec: spec(), createdBy: "owner" });
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await repository.deleteView(OWNER, id, { baseRevision: 1 });
    await expect(repository.getView(OWNER, id)).rejects.toBeInstanceOf(BlackboardNotFoundError);
    expect((await repository.listViews(OWNER, {})).map((view) => view.id)).toEqual([keep.id]);
    expect((await repository.getOrCreateSpace(OWNER)).space.views).toEqual([keep.id]);
    const first = await sql<{ deleted_at: Date }>`SELECT deleted_at FROM blackboard_view WHERE id = ${id}`.execute(repository.kysely);
    await expect(repository.deleteView(OWNER, id, { baseRevision: 1 })).rejects.toBeInstanceOf(BlackboardNotFoundError);
    const second = await sql<{ deleted_at: Date }>`SELECT deleted_at FROM blackboard_view WHERE id = ${id}`.execute(repository.kysely);
    expect(second.rows[0]?.deleted_at).toEqual(first.rows[0]?.deleted_at);
  });

  it("refuses to delete the space's home view", async () => {
    const { id } = await repository.createView(OWNER, { kind: "os", name: "Home", spec: { ...spec(), kind: "os" }, createdBy: "owner" });
    const { revision } = await repository.getOrCreateSpace(OWNER);
    await repository.patchSpace(OWNER, { baseRevision: revision, mutationId: "m_home", patch: { home: id } });
    await expect(repository.deleteView(OWNER, id, { baseRevision: 1 })).rejects.toBeInstanceOf(BlackboardConflictError);
    expect((await repository.getView(OWNER, id)).revision).toBe(1);
  });

  it("purges soft-deleted views older than 30 days with their versions", async () => {
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    await repository.deleteView(OWNER, id, { baseRevision: 1 });
    await sql`UPDATE blackboard_view SET deleted_at = now() - interval '31 days' WHERE id = ${id}`.execute(repository.kysely);
    expect(await repository.purgeDeletedViews()).toBe(1);
    const left = await sql<{ n: number }>`SELECT count(*)::int AS n FROM blackboard_view_version WHERE view_id = ${id}`.execute(repository.kysely);
    expect(Number(left.rows[0]?.n)).toBe(0);
  });

  it("forks a view with a link to where it came from", async () => {
    const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
    const fork = await repository.forkView(OWNER, id, { name: "Money copy" });
    const { view } = await repository.getView(OWNER, fork.id);
    expect(view.name).toBe("Money copy");
    expect(fork.forkedFrom).toBe(id);
  });
});
