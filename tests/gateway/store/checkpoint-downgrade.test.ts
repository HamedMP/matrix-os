import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import { installCommunityApp, reconcileInterruptedInstalls, replaceWithTrash, StoreCommitPendingError, type StoreAppRegistry } from "../../../packages/gateway/src/store/community-installer.js";

/**
 * Outcome: an install whose commit result is unknown is still decided after the gateway is rolled
 * back to the previous build, or forward past this one. The checkpoint is the only record that
 * ties the published files to that commit.
 * Fault (ENG-764 Codex r9 P1-4): this build added a field to the checkpoint file. The previous
 * build's reader rejects unknown fields and its start-up recovery deletes what it cannot read, so
 * a downgrade erased the checkpoint. This build deleted unknown formats the same way.
 */
const LISTING_ID = "abc123:garden";
const V1 = "11111111-2222-4333-8444-555555555555";
const V2 = "22222222-2222-4333-8444-555555555555";
const CALENDAR = { id: "google_calendar", name: "Google Calendar", optional: false, actions: ["list_events", "create_event"] };
const MANIFEST = { name: "Garden", slug: "garden", runtime: "static", version: "0.0.1", storage: { tables: { plants: { columns: { name: "text" } } } } };

/**
 * The checkpoint reader of the build this one replaces (30d21651b1, staging.ts): a strict object
 * of exactly these fields. It is the deployed consumer of the file, so its shape is the contract.
 */
const RollbackBuildCheckpoint = z.strictObject({
  slug: z.string(), listingId: z.string().min(1).max(96), startedAt: z.iso.datetime(), replacing: z.boolean(),
  previousGrant: z.object({ services: z.record(z.string(), z.array(z.string())) }).nullable(),
  previousRecord: z.string().nullable(),
  trash: z.strictObject({ trashPath: z.string().regex(/^\.trash\/[0-9a-f-]{36}$/), entryId: z.uuid() }).nullable(),
  commit: z.strictObject({ token: z.uuid(), versionId: z.string().min(1).max(120) }).nullable().optional(),
});

let root: string, homePath: string;
beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "matrix-store-downgrade-"));
  homePath = join(root, "home");
  await mkdir(homePath);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

const committing: StoreAppRegistry = { register: async (_app, beforeCommit) => { await beforeCommit?.(); } };
/** PostgreSQL finishes the registration, the acknowledgement is lost, and the database cannot be asked. */
const lostAcknowledgement: StoreAppRegistry = {
  register: async (_app, beforeCommit) => { await beforeCommit?.(); throw new Error("Connection terminated unexpectedly"); },
  hasCommit: async () => { throw new Error("connect ECONNREFUSED"); },
};
function release(versionId: string, tables: StoreAppRegistry, update: boolean) {
  return installCommunityApp({
    homePath, jobId: randomUUID(), skipped: [], tables, commitLookupTimeoutMs: 50, manifest: MANIFEST,
    files: [{ path: "index.html", bytes: Buffer.from(versionId === V1 ? "<html>v1</html>" : "<html>v2</html>") }],
    signed: { listingId: LISTING_ID, versionId, version: versionId === V1 ? "1.0.0" : "1.1.0", slug: "garden", name: "Garden", capabilities: [CALENDAR] } as never,
    ...(update ? { replaceExisting: replaceWithTrash(homePath, "garden") } : {}),
  });
}
const CHECKPOINT = () => join(homePath, "data/store-staging/checkpoints/garden.json");
const POLICY = () => join(homePath, "system/app-capabilities.json");
const gardenGrant = async () => (JSON.parse(await readFile(POLICY(), "utf8")) as { apps: Record<string, unknown> }).apps.garden;

describe.skipIf(process.platform !== "linux")("an undecided install checkpoint across gateway builds (ENG-764 Codex r9 P1-4)", () => {
  it("the checkpoint this build leaves for an undecided update is one the previous build reads", async () => {
    await release(V1, committing, false);
    await expect(release(V2, lostAcknowledgement, true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    const saved: unknown = JSON.parse(await readFile(CHECKPOINT(), "utf8"));
    const read = RollbackBuildCheckpoint.safeParse(saved);
    expect(read.error?.issues ?? []).toEqual([]);
    expect(read.data).toMatchObject({ slug: "garden", replacing: true, commit: { versionId: V2 } });
  });

  it("this build still tells its own grant from one the owner changed, with what it wrote kept beside the checkpoint", async () => {
    await release(V1, committing, false);
    await expect(release(V2, lostAcknowledgement, true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    await writeFile(POLICY(), JSON.stringify({ apps: { garden: { services: { google_calendar: ["list_events"] } } } }));
    expect(await reconcileInterruptedInstalls(homePath, { committed: async () => false })).toEqual({ restored: ["garden"], cleared: [], pending: [] });
    expect(await gardenGrant()).toEqual({ services: { google_calendar: ["list_events"] } });
    // Nothing of the decided checkpoint is left behind, in either place.
    const left = await Promise.all(["checkpoints", "checkpoint-writes"].map(dir => readdir(join(homePath, "data/store-staging", dir)).catch(() => [] as string[])));
    expect(left).toEqual([[], []]);
  });

  it("a checkpoint in a format this build does not know is kept, and reported as undecided, at every start", async () => {
    await release(V1, committing, false);
    await expect(release(V2, lostAcknowledgement, true)).rejects.toBeInstanceOf(StoreCommitPendingError);
    // A later build's journal: the same file with something this build has no reader for.
    const later = JSON.stringify({ ...JSON.parse(await readFile(CHECKPOINT(), "utf8")) as object, journal: 3, steps: ["published"] });
    await writeFile(CHECKPOINT(), later);

    for (const committed of [async () => false, async () => true, null]) {
      expect(await reconcileInterruptedInstalls(homePath, { committed })).toEqual({ restored: [], cleared: [], pending: ["garden"] });
      expect(await readFile(CHECKPOINT(), "utf8")).toBe(later);
    }
    // The app it is about is not touched either: v2 stays as published.
    expect(await readFile(join(homePath, "apps/garden/index.html"), "utf8")).toBe("<html>v2</html>");
    // And nothing is published over it: an update would replace the journal with its own.
    await expect(release(V2, committing, true)).rejects.toMatchObject({ code: "unavailable" });
    expect(await readFile(CHECKPOINT(), "utf8")).toBe(later);
  });

  it("a file that is no journal at all (not JSON) is still cleared", async () => {
    await mkdir(join(homePath, "data/store-staging/checkpoints"), { recursive: true });
    await writeFile(CHECKPOINT(), "not a checkpoint");
    expect(await reconcileInterruptedInstalls(homePath, { committed: null })).toEqual({ restored: [], cleared: ["garden"], pending: [] });
    await expect(readFile(CHECKPOINT(), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
