// Spec 2797 → Persistence, Concurrency. Faults caught: a stale write landing,
// a retried mutation applying twice, a view and its version row diverging, a
// space that points at a view that is gone, and data leaking across owners.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import { sql } from "kysely";
import {
  BlackboardConflictError,
  BlackboardNotFoundError,
  BlackboardRepository,
  BlackboardValidationError,
} from "../../../packages/gateway/src/blackboard/repository.js";
import { moneyView } from "../fixtures/money-view.js";

const OWNER = "user_a";
const OTHER = "user_b";

function spec() {
  const { id: _id, ...rest } = moneyView();
  return rest;
}

describe("BlackboardRepository", () => {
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

  it("bootstraps idempotently", async () => {
    await repository.bootstrap();
    const tables = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables WHERE table_name LIKE 'blackboard_%' ORDER BY table_name
    `.execute(repository.kysely);
    expect(tables.rows.map((row) => row.table_name)).toEqual(["blackboard_compose_turn", "blackboard_space", "blackboard_view", "blackboard_view_grant", "blackboard_view_version"]);
  });

  describe("space", () => {
    it("creates an empty space once, with no home, on first read", async () => {
      const first = await repository.getOrCreateSpace(OWNER);
      const second = await repository.getOrCreateSpace(OWNER);
      expect(first).toEqual(second);
      expect(first.revision).toBe(1);
      expect(first.space.home).toBeNull();
      expect(first.space.views).toEqual([]);
      expect(first.space.theme.preset).toBe("night");
    });

    it("patches the theme with a base revision and refuses a stale one without changing anything", async () => {
      await repository.getOrCreateSpace(OWNER);
      const patched = await repository.patchSpace(OWNER, { baseRevision: 1, mutationId: "m_theme", patch: { theme: { preset: "paper" } } });
      expect(patched.revision).toBe(2);
      await expect(repository.patchSpace(OWNER, { baseRevision: 1, mutationId: "m_other", patch: { theme: { preset: "grove" } } })).rejects.toBeInstanceOf(BlackboardConflictError);
      expect((await repository.getOrCreateSpace(OWNER)).space.theme.preset).toBe("paper");
    });

    it("treats a repeated mutation id as already applied", async () => {
      await repository.getOrCreateSpace(OWNER);
      const request = { baseRevision: 1, mutationId: "m_once", patch: { theme: { preset: "ember" as const } } };
      const first = await repository.patchSpace(OWNER, request);
      const again = await repository.patchSpace(OWNER, request);
      expect(again.revision).toBe(first.revision);
    });

    it("refuses a home view that is not in the space", async () => {
      await repository.getOrCreateSpace(OWNER);
      await expect(repository.patchSpace(OWNER, { baseRevision: 1, mutationId: "m_home", patch: { home: "view_01JF9M4TXXXX" } })).rejects.toBeInstanceOf(BlackboardValidationError);
    });
  });

  describe("views", () => {
    it("creates a view, adds it to the space and writes revision 1 with a snapshot", async () => {
      const created = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "kernel" });
      expect(created.id).toMatch(/^view_[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(created.revision).toBe(1);
      const { space } = await repository.getOrCreateSpace(OWNER);
      expect(space.views).toEqual([created.id]);
      const versions = await repository.listVersions(OWNER, created.id, { limit: 10 });
      expect(versions.map((version) => version.revision)).toEqual([1]);
    });

    it("refuses an invalid view before storage", async () => {
      await expect(repository.createView(OWNER, { kind: "app", name: "Bad", spec: { ...spec(), root: { id: "bad", type: "x" } }, createdBy: "owner" })).rejects.toBeInstanceOf(BlackboardValidationError);
      expect((await repository.listViews(OWNER, {})).length).toBe(0);
    });

    it("patches with a base revision; a stale patch returns a conflict and changes nothing", async () => {
      const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
      await repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "m1", ops: [{ op: "replace", path: "/name", value: "Spending" }], summary: "Renamed", author: "owner" });
      await expect(
        repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "m2", ops: [{ op: "replace", path: "/name", value: "Late" }], summary: "Late", author: "owner" }),
      ).rejects.toMatchObject({ latestRevision: 2 });
      const { view, revision } = await repository.getView(OWNER, id);
      expect(view.name).toBe("Spending");
      expect(revision).toBe(2);
    });

    it("applies a repeated mutation id once", async () => {
      const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
      const request = { baseRevision: 1, mutationId: "m_same", ops: [{ op: "add" as const, path: "/state/year", value: "2026" }], summary: "Year", author: "owner" as const };
      await repository.patchView(OWNER, id, request);
      const again = await repository.patchView(OWNER, id, request);
      expect(again.revision).toBe(2);
      expect((await repository.listVersions(OWNER, id, { limit: 10 })).length).toBe(2);
    });

    it("refuses a patch whose result is not a valid view", async () => {
      const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
      await expect(
        repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "m_bad", ops: [{ op: "replace", path: "/root/type", value: "composer" }], summary: "Bad", author: "kernel" }),
      ).rejects.toBeInstanceOf(BlackboardValidationError);
      expect((await repository.getView(OWNER, id)).revision).toBe(1);
    });

    it("writes the view and its version row in one transaction", async () => {
      const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
      await sql`INSERT INTO blackboard_view_version (view_id, revision, ops, inverse_ops, summary, author) VALUES (${id}, 2, '[]', '[]', 'squatter', 'owner')`.execute(repository.kysely);
      await expect(
        repository.patchView(OWNER, id, { baseRevision: 1, mutationId: "m_tx", ops: [{ op: "replace", path: "/name", value: "Torn" }], summary: "Torn", author: "owner" }),
      ).rejects.toThrow();
      const { view, revision } = await repository.getView(OWNER, id);
      expect(view.name).toBe("Money");
      expect(revision).toBe(1);
    });

    it("never shows one owner's views to another", async () => {
      const { id } = await repository.createView(OWNER, { kind: "app", name: "Money", spec: spec(), createdBy: "owner" });
      await expect(repository.getView(OTHER, id)).rejects.toBeInstanceOf(BlackboardNotFoundError);
      expect(await repository.listViews(OTHER, {})).toEqual([]);
      await expect(repository.patchView(OTHER, id, { baseRevision: 1, mutationId: "m_x", ops: [], summary: "x", author: "owner" })).rejects.toBeInstanceOf(BlackboardNotFoundError);
    });

    it("caps views per owner", async () => {
      await repository.getOrCreateSpace(OWNER);
      await sql`UPDATE blackboard_space SET view_order = (SELECT jsonb_agg('view_' || lpad(g::text, 26, '0')) FROM generate_series(1, 200) g) WHERE owner_id = ${OWNER}`.execute(repository.kysely);
      await expect(repository.createView(OWNER, { kind: "app", name: "One more", spec: spec(), createdBy: "owner" })).rejects.toBeInstanceOf(BlackboardValidationError);
    });
  });
});
