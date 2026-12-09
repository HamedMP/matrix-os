import { randomUUID } from "node:crypto";
import { readFile, rename, rm, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BrainDatabase } from "../../packages/gateway/src/brain/database.js";
import { startBrain, type BrainHandle } from "../../packages/gateway/src/startup/brain.js";
import { googleContextOriginId } from "../../packages/gateway/src/google-data/runtime/contexts.js";
import { registerFileRoutes } from "../../packages/gateway/src/server/file-routes.js";
import { fileRename } from "../../packages/gateway/src/file-ops.js";
import { registerFileJobRoutes } from "../../packages/gateway/src/file-jobs/routes.js";
import { batchRename, moveWithoutReplacing, type BatchRenameFs } from "../../packages/gateway/src/file-jobs/batch-rename.js";
import { prepareBrainFileMoves, type BrainFileMovesPort } from "../../packages/gateway/src/files/brain-file-moves.js";
import { recoverInterruptedFileMoves } from "../../packages/gateway/src/files/recover-file-moves.js";
import { recordLearnedNote } from "./brain/sources/learned-note-receipt.js";
import { flagsOn, OWNER } from "./brain/brain-test-support.js";

/**
 * D55 joint qualification (WS-9 consumer + WS-7 producer 8936a43bf0). Real Files single and batch
 * moves against the real Brain port, an exit in the publication gap, a restart on the same disk
 * and owner database, the real startup recovery, then Forget. Owner text survives everywhere;
 * learned blocks go; a replaced path keeps Forget incomplete until the disk proves an outcome.
 */
let home: string;
let db: Kysely<BrainDatabase>;
let brain: BrainHandle;

async function boot() {
  const instance = await KyselyPGlite.create(join(home, "owner-pg"));
  db = new Kysely<BrainDatabase>({ dialect: instance.dialect });
  return startBrain({ app: new Hono(), homePath: home, db, ownerIds: [OWNER], flags: flagsOn(), watchVault: false, answer: null });
}

async function restart() {
  await brain.close();
  await db.destroy();
  brain = await boot();
  expect(brain.runtime).toBeTruthy();
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "ws9-d55-joint-"));
  brain = await boot();
});
afterEach(async () => {
  await brain.close();
  await db.destroy();
  await rm(home, { recursive: true, force: true });
});

async function seed(paths: string[]) {
  const account = randomUUID();
  const consent = randomUUID();
  const originId = googleContextOriginId(OWNER, account, consent);
  const source = await db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal", kind: "gmail",
    connection_id: account, google_consent_id: consent, google_origin_id: originId, status: "complete" })
    .returning("id").executeTakeFirstOrThrow();
  for (const path of paths) {
    const block = `<!-- matrix:derived source=${source.id} -->\nLearned line\n<!-- /matrix:derived -->\n`;
    await recordLearnedNote(db, OWNER, source.id, originId, consent, path, block);
    await brain.runtime!.vault.write({ path, baseEtag: null, content: `Owner text for ${path}\n${block}` });
  }
  return { ownerId: OWNER, googleAccountId: account, consentId: consent, originId, commandId: randomUUID(), revision: 1 };
}
const refs = async () => (await db.selectFrom("brain_source_artifacts").select("ref").orderBy("ref").execute()).map((row) => row.ref);
const forget = (command: Awaited<ReturnType<typeof seed>>) => brain.runtime!.sources!.purgeDelivery(command, new AbortController().signal);
const port = () => brain.fileMovesPort as unknown as BrainFileMovesPort;

async function expectForgotten(locations: Array<[location: string, original: string]>) {
  for (const [location, original] of locations) {
    const note = await readFile(join(home, "brain", location), "utf8");
    expect(note).toContain(`Owner text for ${original}`);
    expect(note).not.toContain("Learned line");
  }
}

describe("D55 joint: Files moves tracked by Brain across a restart", () => {
  it("single rename through the Files route: settles published, then Forget finds the note at its new path", async () => {
    const command = await seed(["People/Family/Mia.md"]);
    const app = new Hono();
    registerFileRoutes(app, { homePath: home, getOwnerId: () => OWNER, brainFileMoves: () => port() });
    const response = await app.request("/api/files/rename", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ from: "brain/People/Family", to: "brain/People/Archive" }),
    });
    expect(response.status).toBe(200);
    expect(await refs()).toEqual(["People/Archive/Mia.md"]);
    await restart();
    expect(await refs()).toEqual(["People/Archive/Mia.md"]);
    await forget(command);
    expect(await refs()).toEqual([]);
    await expectForgotten([["People/Archive/Mia.md", "People/Family/Mia.md"]]);
  });

  it("single rename: exit after publication, before settle; the restarted Brain recovers it as published", async () => {
    const command = await seed(["People/Family/Mia.md", "People/Family friends/Lee.md"]);
    const hang = Promise.withResolvers<void>();
    const reachedSettle = Promise.withResolvers<void>();
    const real = port();
    // The process "exits" inside settle: the disk is published, Brain has only the recorded intent.
    const crashing: BrainFileMovesPort = {
      prepare: async (ownerId, moves, heldLocks) => {
        const plan = await real.prepare(ownerId, moves, heldLocks);
        if (plan.kind !== "tracked") return plan;
        return { ...plan, settle: async () => { reachedSettle.resolve(); await hang.promise; } };
      },
    };
    // The real Files rename below the route: the route's in-process owner guard would outlive a
    // simulated exit, while a real exit releases it.
    const response = fileRename(home, "brain/People/Family", "brain/People/Archive", prepareBrainFileMoves(() => crashing, OWNER));
    await reachedSettle.promise;
    // The failed process releases its path locks. The sibling subprocess fixture
    // exercises the actual exit and stale-holder recovery on this same producer.
    hang.resolve();
    expect((await response).ok).toBe(true);
    await restart();
    expect(await refs()).toEqual(["People/Archive/Mia.md", "People/Family friends/Lee.md"]);
    await forget(command);
    expect(await refs()).toEqual([]);
    await expectForgotten([["People/Archive/Mia.md", "People/Family/Mia.md"], ["People/Family friends/Lee.md", "People/Family friends/Lee.md"]]);
  });

  it("batch rename through the job route: every entry settles published and Forget follows them", async () => {
    const paths = ["Inbox/A.md", "Inbox/B.md"];
    const command = await seed(paths);
    const app = new Hono();
    registerFileJobRoutes(app, { homePath: home, enabled: () => true, ownerOf: () => OWNER, brainFileMoves: () => port() });
    const response = await app.request("/api/files/jobs/batch-rename", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ folder: "brain/Inbox", renames: [{ from: "A.md", to: "01 A.md" }, { from: "B.md", to: "02 B.md" }] }),
    });
    expect(response.status).toBe(200);
    expect(await refs()).toEqual(["Inbox/01 A.md", "Inbox/02 B.md"]);
    await forget(command);
    await expectForgotten([["Inbox/01 A.md", "Inbox/A.md"], ["Inbox/02 B.md", "Inbox/B.md"]]);
  });

  it("batch rename: exit mid-publication with a replaced name; restart completes the batch, Forget waits for the owner, then completes", async () => {
    const paths = ["Inbox/A.md", "Inbox/B.md", "Inbox/C.md"];
    const command = await seed(paths);
    const hang = Promise.withResolvers<void>();
    let moves = 0;
    const exitingFs: BatchRenameFs = {
      async rename(from, to, expected) {
        moves += 1;
        // Phase 1 staged all three; phase 2 published A, then the process exits before B.
        if (moves === 5) {
          // Meanwhile someone creates a new note at B's original name.
          await writeFile(join(home, "brain/Inbox/B.md"), "A different owner's note at the reused path.", { flag: "wx" });
          await hang.promise;
        }
        await moveWithoutReplacing(from, to, expected);
      },
    };
    const job = batchRename(home, "brain/Inbox", paths.map((path) => {
      const name = path.slice("Inbox/".length);
      return { from: name, to: `Moved ${name}` };
    }), exitingFs, prepareBrainFileMoves(() => port(), OWNER));
    await expect.poll(() => moves).toBe(5);

    // Files still owns the outcome for the whole journal. Brain waits even for A,
    // whose bytes are already visible at the destination.
    await restart();
    expect(await refs()).toEqual(["Inbox/A.md", "Inbox/B.md", "Inbox/C.md"]);
    const recovered = await recoverInterruptedFileMoves(home, OWNER, () => port());
    expect(recovered.rolledBack).toBe(true);
    for (const name of ["A", "B", "C"]) {
      await expect(readFile(join(home, `brain/Inbox/Moved ${name}.md`), "utf8")).resolves.toContain(`Owner text for Inbox/${name}.md`);
    }
    // C is proved published. B's original name holds someone else's note, so B stays pending.
    expect(await readFile(join(home, "brain/Inbox/B.md"), "utf8")).toBe("A different owner's note at the reused path.");
    expect(recovered.brainPending).toBe(1);
    expect(await refs()).toEqual(["Inbox/B.md", "Inbox/Moved A.md", "Inbox/Moved C.md"]);

    await expect(forget(command)).rejects.toMatchObject({ code: "unavailable" });
    expect(await brain.runtime!.sources!.status(OWNER, "gmail")).toMatchObject({ status: "forgetting", error: "move_pending" });

    // The owner sets the replacement aside; the disk now proves B published.
    await rename(join(home, "brain/Inbox/B.md"), join(home, "brain/Inbox/Replacement.md"));
    await forget(command);
    expect(await refs()).toEqual([]);
    await expectForgotten([["Inbox/Moved A.md", "Inbox/A.md"], ["Inbox/Moved B.md", "Inbox/B.md"], ["Inbox/Moved C.md", "Inbox/C.md"]]);
    expect(await readFile(join(home, "brain/Inbox/Replacement.md"), "utf8")).toBe("A different owner's note at the reused path.");

    // The interrupted caller cannot publish its old staging name after startup recovery.
    hang.resolve();
    await expect(job).rejects.toMatchObject({ code: "conflict" });
  });
});
