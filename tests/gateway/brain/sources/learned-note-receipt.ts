import type { Kysely } from "kysely";
import type { BrainDatabase } from "../../../../packages/gateway/src/brain/database.js";
import { brainCopyHash } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";

export async function recordLearnedNote(db: Kysely<BrainDatabase>, ownerId: string, sourceId: string,
  originId: string, consentId: string, path: string, block: string) {
  const { id } = await db.insertInto("brain_source_artifacts")
    .values({ source_id: sourceId, kind: "note", ref: path }).returning("id").executeTakeFirstOrThrow();
  const entityRef = "brain-note-" + id;
  await createGoogleProvenanceStore(db).record({
    ownerId, kind: "derived", entityRef, contentHash: brainCopyHash(block),
    origins: [{ connectionId: originId, profileId: "fixture", profileRevision: 1, purpose: "brain_personal_index" }],
    retention: { choice: "until", deadline: new Date(Date.now() + 600_000).toISOString(), decisionId: consentId },
  });
  return entityRef;
}
