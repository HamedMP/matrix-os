import { randomUUID } from "node:crypto";
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { BrainDatabase } from "../../../../packages/gateway/src/brain/database.js";
import { brainCopyHash } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { withOwnerFileMutation } from "../../../../packages/gateway/src/owner-file-mutations.js";
import { startBrain, type BrainHandle } from "../../../../packages/gateway/src/startup/brain.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { flagsOn, OWNER } from "../brain-test-support.js";

let home: string;
let db: Kysely<BrainDatabase>;
let brain: BrainHandle;
async function boot() {
  const instance = await KyselyPGlite.create(join(home, "owner-pg"));
  db = new Kysely<BrainDatabase>({ dialect: instance.dialect });
  return startBrain({ app: new Hono(), homePath: home, db, ownerIds: [OWNER],
    flags: flagsOn(), watchVault: false, answer: null });
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "brain-move-restart-"));
  brain = await boot();
});
afterEach(async () => { await brain.close(); await db.destroy(); await rm(home, { recursive: true, force: true }); });

async function seed(paths: string[]) {
  const account = randomUUID();
  const consent = randomUUID();
  const originId = googleContextOriginId(OWNER, account, consent);
  const source = await db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal", kind: "gmail",
    connection_id: account, google_consent_id: consent, google_origin_id: originId, status: "complete" })
    .returning("id").executeTakeFirstOrThrow();
  for (const path of paths) {
    const block = `<!-- matrix:derived source=${source.id} -->\nLearned line\n<!-- /matrix:derived -->\n`;
    const artifact = await db.insertInto("brain_source_artifacts").values({ source_id: source.id, kind: "note", ref: path })
      .returning("id").executeTakeFirstOrThrow();
    await createGoogleProvenanceStore(db).record({ ownerId: OWNER, kind: "derived", entityRef: `brain-note-${artifact.id}`,
      contentHash: brainCopyHash(block), origins: [{ connectionId: originId, profileId: "brain-fixture", profileRevision: 1, purpose: "brain_personal_index" }],
      retention: { choice: "until", deadline: new Date(Date.now() + 600_000).toISOString(), decisionId: consent } });
    await brain.runtime!.vault.write({ path, baseEtag: null,
      content: `Owner text for ${path}\n${block}` });
  }
  return { ownerId: OWNER, googleAccountId: account, consentId: consent, originId, commandId: randomUUID(), revision: 1 };
}
const refs = async () => (await db.selectFrom("brain_source_artifacts").select("ref").orderBy("ref").execute()).map(row => row.ref);

// Exercise the Files port at the boundary between the disk and Postgres. A fresh composer gets
// the same disk and owner database, but none of the first gateway's plans or callbacks.
async function interrupt(moves: { from: string; to: string }[], published: number, replacement?: string) {
  await withOwnerFileMutation(home, async () => {
    const entries = await Promise.all(moves.map(async (move) => {
      const stat = await lstat(join(home, move.from), { bigint: true });
      return { ...move, identity: { dev: String(stat.dev), ino: String(stat.ino), birthtimeNs: String(stat.birthtimeNs),
        kind: stat.isDirectory() ? "directory" as const : "file" as const } };
    }));
    expect((await brain.fileMovesPort!.prepare(OWNER, entries)).kind).toBe("tracked");
    for (const move of moves.slice(0, published)) await rename(join(home, move.from), join(home, move.to));
    if (replacement) await writeFile(join(home, replacement), "A different owner's note at the reused path.", { flag: "wx" });
  });
  await brain.close();
  await db.destroy();
  brain = await boot();
  expect(brain.runtime).toBeTruthy();
}

it.each([false, true])("recovers a single directory move before Forget (published = %s)", async (published) => {
  const path = "People/Family/Mia.md";
  const sibling = "People/Family friends/Lee.md";
  const command = await seed([path, sibling]);
  const capture = { clientCaptureId: randomUUID(), text: "My own capture", channel: "overlay" as const, target: { kind: "note" as const, path } };
  await brain.capturePort!.capture(OWNER, capture);
  await brain.idle();
  const copy = await db.selectFrom("brain_items").select("id").where("scope_id", "=", OWNER).where("path", "=", path)
    .where("google_origin", "=", true).where("deleted_at", "is", null).executeTakeFirstOrThrow();
  const settings = brain.runtime!.settings!;
  await settings.setPaused(true, (await settings.get()).revision);
  const move = { from: "brain/People/Family", to: "brain/People/Archive" };
  await interrupt([move], published ? 1 : 0);
  const actual = published ? "People/Archive/Mia.md" : path;
  expect(await refs()).toEqual([actual, sibling].sort());
  expect(await brain.capturePort!.capture(OWNER, capture)).toMatchObject({ replayed: true, targetPath: actual });
  await brain.runtime!.sources!.purgeDelivery(command, new AbortController().signal);
  expect(await createGoogleProvenanceStore(db).inspect(OWNER, "derived", `brain-item-${copy.id}`)).toMatchObject({ state: "deleted" });
  expect(await refs()).toEqual([]);
  for (const [location, original] of [[actual, path], [sibling, sibling]]) {
    const note = await readFile(join(home, "brain", location!), "utf8");
    expect(note).toContain(`Owner text for ${original}`);
    expect(note).not.toContain("Learned line");
    if (location === actual) expect(note).toContain("My own capture");
  }
});

it("recovers a mixed batch per entry and keeps Forget incomplete until a replacement is resolved", async () => {
  const paths = ["Inbox/A.md", "Inbox/B.md", "Inbox/C.md"];
  const command = await seed(paths);
  const moves = paths.map(path => ({ from: `brain/${path}`, to: `brain/${path.replace("Inbox/", "Inbox/Moved ")}` }));
  const replacement = moves[1]!.from;
  const untracked = { from: "brain/Inbox/Personal.md", to: "brain/Inbox/Renamed personal.md" };
  await writeFile(join(home, untracked.from), "Personal note outside the source.");
  await interrupt([untracked, ...moves], 3, replacement);
  expect(await refs()).toEqual(["Inbox/B.md", "Inbox/C.md", "Inbox/Moved A.md"]);
  const capture = { clientCaptureId: randomUUID(), text: "Capture for the published file", channel: "overlay" as const,
    target: { kind: "note" as const, path: paths[1]! } };
  await expect(brain.capturePort!.capture(OWNER, capture)).rejects.toMatchObject({ code: "conflict" });
  expect(await db.selectFrom("brain_captures").select("id").where("client_capture_id", "=", capture.clientCaptureId).execute()).toEqual([]);
  const forget = () => brain.runtime!.sources!.purgeDelivery(command, new AbortController().signal);
  await expect(forget()).rejects.toMatchObject({ code: "unavailable" });
  expect(await brain.runtime!.sources!.status(OWNER, "gmail")).toMatchObject({ status: "forgetting", error: "move_pending" });
  expect(await readFile(join(home, replacement), "utf8")).toBe("A different owner's note at the reused path.");
  expect(await readFile(join(home, moves[1]!.to), "utf8")).toContain("Learned line");

  // The owner sets their replacement aside. Retry uses the original inode at its published destination.
  await rename(join(home, replacement), join(home, "brain/Inbox/Replacement.md"));
  await forget();
  expect(await refs()).toEqual([]);
  for (const [idx, location] of [moves[0]!.to, moves[1]!.to, moves[2]!.from].entries()) {
    const note = await readFile(join(home, location), "utf8");
    expect(note).toContain(`Owner text for ${paths[idx]}`);
    expect(note).not.toContain("Learned line");
  }
  expect(await readFile(join(home, "brain/Inbox/Replacement.md"), "utf8")).toBe("A different owner's note at the reused path.");
  expect(await readFile(join(home, untracked.to), "utf8")).toBe("Personal note outside the source.");
});
