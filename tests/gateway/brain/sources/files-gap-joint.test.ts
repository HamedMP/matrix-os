import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { expect, it } from "vitest";
import type { BrainDatabase } from "../../../../packages/gateway/src/brain/database.js";
import { startBrain } from "../../../../packages/gateway/src/startup/brain.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { recoverInterruptedFileMoves } from "../../../../packages/gateway/src/files/recover-file-moves.js";
import { recordLearnedNote } from "./learned-note-receipt.js";
import { flagsOn, OWNER } from "../brain-test-support.js";

it.each(["single","phase1","partial","replacement"])("restarts the actual Files %s publication", async mode => {
  const home = await mkdtemp(join(tmpdir(),"ws7-real-files-"));
  const boot = async () => {
    const store = await KyselyPGlite.create(join(home,"owner-pg"));
    const db = new Kysely<BrainDatabase>({dialect:store.dialect});
    const brain = await startBrain({app:new Hono(),homePath:home,db,ownerIds:[OWNER],flags:flagsOn(),watchVault:false,answer:null});
    return {brain,db};
  };
  let live: Awaited<ReturnType<typeof boot>> | undefined;
  const close = async () => { if (live) { await live.brain.close(); await live.db.destroy(); live = undefined; } };
  try {
    live = await boot();
    const {brain,db} = live;
    const settings = brain.runtime!.settings!;
    await settings.setPaused(true,(await settings.get()).revision);
    const account = randomUUID(), consent = randomUUID();
    const origin = googleContextOriginId(OWNER,account,consent);
    const source = await db.insertInto("brain_sources").values({scope_kind:"personal",scope_id:OWNER,kind:"gmail",status:"complete",
      connection_id:account,google_consent_id:consent,google_origin_id:origin}).returning("id").executeTakeFirstOrThrow();
    for (const name of ["Ada","Bo"]) {
      const path = `People/${name}.md`;
      const block = `<!-- matrix:derived source=${source.id} -->\nLearned detail\n<!-- /matrix:derived -->\n`;
      await recordLearnedNote(db, OWNER, source.id, origin, consent, path, block);
      await brain.runtime!.vault.write({path,baseEtag:null,content:`Owner wrote ${name}\n${block}`});
    }
    await writeFile(join(home,"brain/People/Owner.md"),"Untracked personal note");
    const capture = {clientCaptureId:randomUUID(),text:"Owner capture",channel:"overlay" as const,target:{kind:"note" as const,path:"People/Ada.md"}};
    await brain.capturePort!.capture(OWNER,capture);
    await close();
    try {
      await promisify(execFile)(process.execPath,["--import=tsx",resolve("tests/gateway/brain/sources/files-gap-child.ts"),home,mode,OWNER],{timeout:30_000});
      throw new Error("Expected child exit");
    } catch (error) {
      if ((error as {code:unknown}).code !== 73) throw error;
    }
    // Files really reached publication before a new Brain and Files startup opens the persisted state.
    const staged = mode === "phase1" ? (await readdir(join(home,"brain/People"))).find(name=>name.startsWith(".rename-")) : "New Ada.md";
    expect(await readFile(join(home,"brain/People",staged!),"utf8")).toContain("Owner capture");
    live = await boot();
    const recovered = await recoverInterruptedFileMoves(home,OWNER,() => live!.brain.fileMovesPort);
    const names = await live.db.selectFrom("brain_source_artifacts").select("ref").orderBy("ref").execute();
    const pending = await live.db.selectFrom("brain_file_move_intents").select(["from_path","to_path"]).execute();
    const ada = mode === "phase1" ? "People/Ada.md" : "People/New Ada.md";
    const boTarget = mode === "partial" || mode === "replacement" ? "People/New Bo.md" : "People/Bo.md";
    const replay = await live.brain.capturePort!.capture(OWNER,capture);
    const command = {ownerId:OWNER,googleAccountId:account,consentId:consent,originId:origin,revision:1,commandId:randomUUID()};
    const forget = () => live!.brain.runtime!.sources!.purgeDelivery(command,AbortSignal.timeout(10_000));
    if (mode === "replacement") {
      await expect(forget()).rejects.toMatchObject({code:"unavailable"});
      expect(await live.brain.runtime!.sources!.status(OWNER,"gmail")).toMatchObject({status:"forgetting",error:"move_pending"});
      expect(await readFile(join(home,"brain/People/Bo.md"),"utf8")).toBe("Replacement stays intact");
      expect(await readFile(join(home,"brain",boTarget),"utf8")).toContain("Learned detail");
    }
    expect({recovered,names,pending,replay:replay.targetPath}).toEqual({recovered:{rolledBack:mode !== "single",brainPending:mode==="replacement"?1:0},
      names:[ada,mode === "replacement" ? "People/Bo.md" : boTarget].sort().map(ref=>({ref})),pending:mode==="replacement"?[{from_path:"People/Bo.md",to_path:"People/New Bo.md"}]:[],replay:ada});
    if (mode === "replacement") {
      // Another owner can Forget a note with the same relative name while this owner's move is pending.
      const otherHome = join(home,"second-owner-home");
      await mkdir(otherHome);
      const otherId = "second-owner", otherAccount = randomUUID(), otherConsent = randomUUID();
      const otherOrigin = googleContextOriginId(otherId,otherAccount,otherConsent);
      const other = await startBrain({app:new Hono(),homePath:otherHome,db:live.db,ownerIds:[otherId],flags:flagsOn(),watchVault:false,answer:null});
      try {
        const source = await live.db.insertInto("brain_sources").values({scope_kind:"personal",scope_id:otherId,kind:"gmail",status:"complete",
          connection_id:otherAccount,google_consent_id:otherConsent,google_origin_id:otherOrigin}).returning("id").executeTakeFirstOrThrow();
        const block = `<!-- matrix:derived source=${source.id} -->\nSecond learned line\n<!-- /matrix:derived -->\n`;
        await recordLearnedNote(live.db, otherId, source.id, otherOrigin, otherConsent, "People/Bo.md", block);
        await other.runtime!.vault.write({path:"People/Bo.md",baseEtag:null,content:`Second owner's text\n${block}`});
        await other.runtime!.sources!.purgeDelivery({ownerId:otherId,googleAccountId:otherAccount,consentId:otherConsent,originId:otherOrigin,revision:1,commandId:randomUUID()},AbortSignal.timeout(10_000));
        const second = await readFile(join(otherHome,"brain/People/Bo.md"),"utf8");
        expect(second).toContain("Second owner's text");
        expect(second).not.toContain("Second learned line");
        expect(await readFile(join(home,"brain",boTarget),"utf8")).toContain("Learned detail");
      } finally { await other.close(); }
      await rename(join(home,"brain/People/Bo.md"),join(home,"brain/People/Replacement.md"));
    }
    await forget();
    const note = await readFile(join(home,"brain",ada),"utf8");
    expect(note).toContain("Owner wrote Ada");
    expect(note).toContain("Owner capture");
    expect(note).not.toContain("Learned detail");
    const bo = await readFile(join(home,"brain",boTarget),"utf8");
    expect(bo).toContain("Owner wrote Bo");
    expect(bo).not.toContain("Learned detail");
    if (mode === "replacement") expect(await readFile(join(home,"brain/People/Replacement.md"),"utf8")).toBe("Replacement stays intact");
    const untracked = mode==="partial" || mode==="replacement" ? "New Owner.md" : "Owner.md";
    expect(await readFile(join(home,"brain/People",untracked),"utf8")).toBe("Untracked personal note");
  } finally { await close(); await rm(home,{recursive:true,force:true}); }
},60_000);
