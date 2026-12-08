import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Hono } from "hono";
import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import type { BrainDatabase } from "../../../../packages/gateway/src/brain/database.js";
import { createBrainFileMoves } from "../../../../packages/gateway/src/brain/file-moves.js";
import { registerFileRoutes } from "../../../../packages/gateway/src/server/file-routes.js";
import { withOwnerFileMutation } from "../../../../packages/gateway/src/owner-file-mutations.js";
import { batchRename, moveWithoutReplacing } from "../../../../packages/gateway/src/file-jobs/batch-rename.js";

async function main() {
  const [home, mode, owner] = process.argv.slice(2);
  const database = await KyselyPGlite.create(join(home!, "owner-pg"));
  const db = new Kysely<BrainDatabase>({ dialect: database.dialect });
  const port = createBrainFileMoves(db, owner!, home!);
  const crash = async () => { await db.destroy(); process.exit(73); };
  if (mode === "single") {
    const app = new Hono();
    registerFileRoutes(app, { homePath: home!, getOwnerId: () => owner, brainFileMoves: () => ({
      ...port, async prepare(id, entries, heldLocks) {
        const plan = await port.prepare(id, entries, heldLocks);
        if (plan.kind !== "tracked") throw new Error("Missing durable intent");
        return { ...plan, async settle(entry) {
          if (entry.outcome === "published") await crash();
          await plan.settle(entry);
        }};
      }
    }) });
    const response = await app.request("/api/files/rename", { method:"POST", headers:{"content-type":"application/json"},
      body:JSON.stringify({from:"brain/People/Ada.md",to:"brain/People/New Ada.md"}) });
    throw new Error(`Rename returned ${response.status} without reaching publication`);
  }
  const entries = ["Ada", "Bo", "Owner"].map(name => ({from:`${name}.md`,to:`New ${name}.md`}));
  await withOwnerFileMutation(home!, () => batchRename(home!, "brain/People", entries, {
    async rename(from, to, expected) {
      await moveWithoutReplacing(from, to, expected);
      if (mode === "phase1" && from.endsWith("/Ada.md")) await crash();
      if (to.endsWith("/New Ada.md")) {
        if (mode === "replacement") await writeFile(join(home!, "brain/People/Bo.md"), "Replacement stays intact", {flag:"wx"});
        await crash();
      }
    }
  }, moves => port.prepare(owner!, moves)));
  throw new Error("Batch missed the publication gap");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
