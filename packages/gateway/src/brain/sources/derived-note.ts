import { sql, type Kysely } from "kysely";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { assertBrainMoveWritable } from "../file-moves.js";
import { personFileName } from "../onboarding/person-notes.js";
import { BrainNoteConflict, type VaultService } from "../vault-service.js";
import { scrubDerivedNote } from "./forget.js";
import { brainCopyHash, brainParentBindings, registerBrainCopy, requireBrainSource } from "./provenance.js";

const NOTE_WRITE_LEASE_MS = 30_000;

export async function writeGooglePersonNote(
  db: Kysely<BrainDatabase>, vault: VaultService, ownerId: string, sourceId: string, entityId: string, name: string, relation: string | null,
): Promise<string | null> {
  const file = personFileName(name);
  if (!file) return null;
  const path = `People/${file}`;
  const clean = (text: string) => text.replace(/[<>\r\n]/g, " ");
  const opener = `<!-- matrix:derived source=${sourceId} -->`;
  const block = `${opener}\n# ${clean(name)}\n${relation ? `- Relation: ${clean(relation)}\n` : ""}<!-- /matrix:derived -->\n`;
  const until = new Date(Date.now() + NOTE_WRITE_LEASE_MS);
  const artifact = await vault.withOwnerMutation(() => db.transaction().execute(async (trx) => {
    await assertBrainMoveWritable(trx, ownerId, path);
    await requireBrainSource(trx, ownerId, sourceId);
    const bindings = (await brainParentBindings(trx, ownerId, "entity", [entityId])).get(entityId)!;
    const tracked = await trx.insertInto("brain_source_artifacts")
      .values({ kind: "note", source_id: sourceId, ref: path, write_until: until })
      .onConflict((conflict) => conflict.columns(["source_id", "kind", "ref", "app"]).doUpdateSet({ write_until: until })
        .where(sql<boolean>`brain_source_artifacts.write_until IS NULL OR brain_source_artifacts.write_until <= now()`))
      .returning("id").executeTakeFirst();
    if (!tracked) throw new BrainError("conflict");
    await registerBrainCopy(trx, ownerId, "note", tracked.id, brainCopyHash(block), bindings);
    return tracked;
  }));
  try {
    let current = null;
    try {
      current = await vault.read(path);
    } catch (error: unknown) {
      if (!(error instanceof BrainError && error.code === "not_found")) throw error;
    }
    if (!current?.content.includes(opener)) {
      if (Date.now() >= until.getTime()) throw new BrainError("conflict");
      const content = current ? `${current.content}\n\n${block}` : `${block}\n## Notes\n`;
      await vault.write({ path, content, baseEtag: current?.etag ?? null });
    }
    return path;
  } catch (error: unknown) {
    if (error instanceof BrainNoteConflict) return null;
    throw error;
  } finally {
    const stillTracked = await db.updateTable("brain_source_artifacts").set({ write_until: null })
      .where("id", "=", artifact.id).where("write_until", "=", until).returning("id").executeTakeFirst();
    if (!stillTracked) await scrubDerivedNote(vault, path, sourceId);
  }
}
