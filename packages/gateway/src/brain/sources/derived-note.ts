import { sql, type Kysely } from "kysely";
import type { BrainDatabase } from "../database.js";
import { BrainError } from "../errors.js";
import { assertBrainMoveWritable } from "../file-moves.js";
import { personFileName } from "../onboarding/person-notes.js";
import { BrainNoteConflict, type VaultService } from "../vault-service.js";
import { createGoogleProvenanceStore } from "../../google-data/provenance/index.js";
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
  const hash = brainCopyHash(block);
  const artifact = await vault.withOwnerMutation(() => db.transaction().execute(async (trx) => {
    await assertBrainMoveWritable(trx, ownerId, path);
    await requireBrainSource(trx, ownerId, sourceId);
    const bindings = (await brainParentBindings(trx, ownerId, "entity", [entityId])).get(entityId)!;
    const tracked = await trx.insertInto("brain_source_artifacts")
      .values({ kind: "note", source_id: sourceId, ref: path, write_until: until, note_publication: "prepared" })
      .onConflict((conflict) => conflict.columns(["source_id", "kind", "ref", "app"]).doUpdateSet({ write_until: until })
        .where(sql<boolean>`brain_source_artifacts.write_until IS NULL OR brain_source_artifacts.write_until <= now()`))
      .returning(["id", "note_publication", "note_base_etag"]).executeTakeFirst();
    if (!tracked) throw new BrainError("conflict");
    const previous = await createGoogleProvenanceStore<BrainDatabase>(trx).inspect(ownerId, "derived", `brain-note-${tracked.id}`);
    // A repeat confirmation may refer to a different person or relation at the same path.
    // Preserve the receipt for the block that may already have reached the vault.
    if (tracked.note_publication !== "prepared" && previous?.contentHash !== hash) throw new BrainError("conflict");
    await registerBrainCopy(trx, ownerId, "note", tracked.id, hash, bindings);
    return tracked;
  }));
  const held = () => db.updateTable("brain_source_artifacts")
    .where("id", "=", artifact.id).where("ref", "=", path).where("write_until", "=", until);
  try {
    let current = null;
    try {
      current = await vault.read(path);
    } catch (error: unknown) {
      if (!(error instanceof BrainError && error.code === "not_found")) throw error;
    }
    if (!current?.content.includes(block)) {
      const baseEtag = current?.etag ?? null;
      const retryAtBase = artifact.note_publication === "publishing" && artifact.note_base_etag === baseEtag;
      if (current?.content.includes(opener) || (artifact.note_publication !== "prepared" && !retryAtBase)) throw new BrainError("conflict");
      const content = current ? `${current.content}\n\n${block}` : `${block}\n## Notes\n`;
      await vault.write({ path, content, baseEtag }, async () => {
        // Runs under the vault's publication guard. A delayed or replaced writer loses admission.
        const reserved = await held().set({ note_publication: "publishing", note_base_etag: baseEtag })
          .where("write_until", ">", sql<Date>`clock_timestamp()`)
          .where("source_id", "in", db.selectFrom("brain_sources").select("id")
            .where("id", "=", sourceId).where("status", "not like", "forget%")).returning("id").executeTakeFirst();
        return Boolean(reserved);
      });
    }
    const saved = await held().set({ note_publication: "published", note_base_etag: null }).returning("id").executeTakeFirst();
    if (!saved) throw new BrainError("conflict");
    return path;
  } catch (error: unknown) {
    if (error instanceof BrainNoteConflict) {
      // This error comes from a check before rename. Preserve any previous publication attempt.
      if (artifact.note_publication === "prepared") await held().set({ note_publication: "prepared", note_base_etag: null }).execute();
      return null;
    }
    throw error;
  } finally {
    await held().set({ write_until: null }).execute();
  }
}
