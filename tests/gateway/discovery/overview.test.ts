import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runDiscoveryMigrations } from "../../../packages/gateway/src/discovery/database.js";
import { coverageStatus, OverviewService } from "../../../packages/gateway/src/discovery/overview-service.js";
import { ProgrammeService } from "../../../packages/gateway/src/discovery/programme-service.js";
import { createTestDb, programmeBody } from "./helpers.js";

describe("discovery home overview", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let programmes: ProgrammeService;
  beforeEach(async () => {
    handle = await createTestDb();
    await runDiscoveryMigrations(handle.db as never);
    programmes = new ProgrammeService({ db: handle.db as never, ownerId: "owner_1", host: { kind: "creator_computer", label: "this computer" } });
  });
  afterEach(async () => handle.destroy());

  it("links every stat to the filtered list it counts", async () => {
    const { programme } = await programmes.create("owner_1", programmeBody);
    const overview = await new OverviewService(programmes).overview(programme.id);
    expect(overview.stats.map((s) => s.key)).toEqual(["interviews", "responses", "captures", "processes", "opportunities"]);
    for (const stat of overview.stats) expect(stat.href.programmeId).toBe(programme.id);
    expect(overview.stats[0]!.href).toEqual({ view: "interviews", programmeId: programme.id, filter: { status: "done" } });
  });

  it("shows empty states, not invented numbers, for an empty programme", async () => {
    const { programme } = await programmes.create("owner_1", programmeBody);
    const overview = await new OverviewService(programmes).overview(programme.id);
    for (const stat of overview.stats) {
      expect(stat.value).toBe(0);
      expect(stat.detail).toBeNull();
    }
    expect(overview.coverage.map((row) => [row.team, row.ratio, row.status])).toEqual(programmeBody.teams.map((team) => [team, null, "not_started"]));
    expect(overview.topOpportunities).toEqual([]);
  });

  it("derives coverage from its sources and never reports 0% or 100% for a team nobody was invited from", async () => {
    const { programme } = await programmes.create("owner_1", programmeBody);
    const overview = await new OverviewService(programmes, {
      interviews: async () => ({ done: 25, invited: 30, byTeam: { Finance: { invited: 16, done: 14 }, Operations: { invited: 14, done: 11 } } }),
      captures: async () => ({ total: 7, hours: 31.4, byTeam: { Finance: 6, Operations: 0 } }),
    }).overview(programme.id);
    expect(overview.stats[0]).toMatchObject({ value: 25, detail: "of 30 invited" });
    expect(overview.stats[2]).toMatchObject({ value: 7, detail: "31 h of real work" });
    const byTeam = Object.fromEntries(overview.coverage.map((row) => [row.team, row.status]));
    expect(byTeam).toEqual({ Finance: "on_track", Operations: "needs_captures", Sales: "not_started", HR: "not_started" });
  });

  it("treats team names like constructor and __proto__ as plain names (zero counts, valid response)", async () => {
    const { programme } = await programmes.create("owner_1", { ...programmeBody, teams: ["constructor", "__proto__", "toString"] });
    const overview = await new OverviewService(programmes).overview(programme.id);
    expect(overview.coverage.map((row) => [row.team, row.invited, row.done, row.captures, row.sops])).toEqual([
      ["constructor", 0, 0, 0, 0],
      ["__proto__", 0, 0, 0, 0],
      ["toString", 0, 0, 0, 0],
    ]);
  });

  it("classifies coverage by the table", () => {
    expect(coverageStatus({ invited: 0, done: 0, captures: 0, sops: 0 })).toEqual({ ratio: null, status: "not_started" });
    expect(coverageStatus({ invited: 10, done: 0, captures: 0, sops: 0 })).toEqual({ ratio: 0, status: "in_progress" });
    expect(coverageStatus({ invited: 10, done: 8, captures: 1, sops: 0 })).toEqual({ ratio: 0.8, status: "on_track" });
    expect(coverageStatus({ invited: 10, done: 3, captures: 0, sops: 0 })).toEqual({ ratio: 0.3, status: "needs_captures" });
  });

  it("surfaces Retry hatch when a rabbit hatch failed and keeps the programme usable", async () => {
    const failing = new ProgrammeService({
      db: handle.db as never, ownerId: "owner_1", host: { kind: "creator_computer", label: "this computer" },
      rabbits: { hatch: async ({ role }) => { if (role === "writer") throw new Error("ws6 down"); return { draftId: `draft_${role}`, rabbitId: `rabbit_${role}` }; } },
      warn: () => undefined,
    });
    const detail = await failing.create("owner_1", programmeBody);
    expect(detail.rabbits.map((r) => r.hatch)).toEqual(["hatched", "hatched", "failed"]);
    const overview = await new OverviewService(failing).overview(detail.programme.id);
    expect(overview.needs).toEqual([{ kind: "retry_hatch", role: "writer" }]);
  });
});
