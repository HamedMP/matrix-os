import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_VIEW_SLOTS_PER_OWNER, MAX_VIEW_STATE_BYTES } from "@matrix-os/contracts/view-registry";
import { ViewSlotConflictError, ViewSlotLimitError, ViewSlotRepository, ViewSlotTooLargeError } from "../../packages/gateway/src/views/slot-repository";

let pglite: InstanceType<typeof KyselyPGlite>;
let kysely: Kysely<any>;
let repo: ViewSlotRepository;

beforeEach(async () => {
  pglite = await KyselyPGlite.create();
  kysely = new Kysely<any>({ dialect: pglite.dialect });
  repo = new ViewSlotRepository(kysely);
  await repo.bootstrap();
});
afterEach(async () => { await kysely.destroy(); });

describe("view state slots", () => {
  it("starts empty at revision 0 and writes revision-checked", async () => {
    expect(await repo.get("u1", "studio")).toEqual({ view: "studio", revision: 0, document: {}, updatedAt: null });
    expect(await repo.patch("u1", "studio", 0, { pane: "left" })).toBe(1);
    expect(await repo.patch("u1", "studio", 1, { pane: "right" })).toBe(2);
    expect((await repo.get("u1", "studio")).document).toEqual({ pane: "right" });
  });

  // Fault: a stale writer (another device) silently overwrites a newer state.
  it("refuses a stale revision with the latest one, and two first writes give one winner", async () => {
    await repo.patch("u1", "studio", 0, { a: 1 });
    await expect(repo.patch("u1", "studio", 0, { a: 2 })).rejects.toMatchObject({ latestRevision: 1 });
    await expect(repo.patch("u1", "studio", 5, { a: 3 })).rejects.toBeInstanceOf(ViewSlotConflictError);
    const results = await Promise.allSettled([repo.patch("u1", "canvas", 0, { x: 1 }), repo.patch("u1", "canvas", 0, { x: 2 })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("refuses a document over 256 KB", async () => {
    await expect(repo.patch("u1", "studio", 0, { blob: "x".repeat(MAX_VIEW_STATE_BYTES) })).rejects.toBeInstanceOf(ViewSlotTooLargeError);
  });

  it("caps an owner at 64 slots, and other owners are unaffected", async () => {
    const results = await Promise.allSettled(Array.from({ length: MAX_VIEW_SLOTS_PER_OWNER + 1 }, (_, i) => repo.patch("u1", `view:p.v${i}`, 0, {})));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(MAX_VIEW_SLOTS_PER_OWNER);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: expect.any(ViewSlotLimitError) });
    expect(await repo.patch("u2", "studio", 0, {})).toBe(1);
  });

  it("keeps the owners apart and records disabled views", async () => {
    await repo.setEnabled("u1", "view:matrix.win11", false);
    await repo.setEnabled("u1", "view:matrix.win11", false);
    expect([...await repo.disabled("u1")]).toEqual(["view:matrix.win11"]);
    expect([...await repo.disabled("u2")]).toEqual([]);
    await repo.setEnabled("u1", "view:matrix.win11", true);
    expect([...await repo.disabled("u1")]).toEqual([]);
  });

  // B5 watchdog: 3 crashes in 10 minutes mark a view crashed; the owner turning it on again clears it.
  it("marks a view crashed at its third crash within 10 minutes, and clears it when turned on", async () => {
    const t0 = new Date("2026-12-08T06:00:00Z");
    const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
    expect(await repo.recordCrash("u1", "view:a.main", at(0))).toBe(false);
    expect(await repo.recordCrash("u1", "view:a.main", at(11))).toBe(false);
    expect(await repo.recordCrash("u1", "view:a.main", at(15))).toBe(false);
    expect(await repo.crashed("u1")).toEqual(new Set());
    expect(await repo.recordCrash("u1", "view:a.main", at(16))).toBe(true);
    expect(await repo.crashed("u1")).toEqual(new Set(["view:a.main"]));
    expect(await repo.crashed("u2")).toEqual(new Set());
    await repo.setEnabled("u1", "view:a.main", true);
    expect(await repo.crashed("u1")).toEqual(new Set());
    expect(await repo.recordCrash("u1", "view:a.main", at(17))).toBe(false);
  });
});
