import { randomBytes, randomUUID } from "node:crypto";
import type { Kysely, Selectable, Transaction } from "kysely";
import { CertificateImpactSchema, type Certificate, type PublicCertificate } from "@matrix-os/contracts/academy";
import { z } from "zod/v4";
import { findTrack } from "@matrix-os/contracts/academy";
import type { AcademyCertificatesTable, AcademyDatabase } from "./database.js";
import { AcademyError } from "./errors.js";

/**
 * Publishes the public half of a certificate to the platform's `/cert/<slug>` page. It receives only
 * {@link PublicCertificate} (name, track, date, lesson count), never the private impact or the owner id.
 */
export interface CertificatePublisher {
  publish(slug: string, certificate: PublicCertificate): Promise<void>;
  revoke(slug: string): Promise<void>;
  verifyUrl(slug: string): string;
}

const ImpactListSchema = z.array(CertificateImpactSchema).max(8);
const MAX_CERTIFICATES = 100;

export function createAcademyCertificates(deps: {
  db: Kysely<AcademyDatabase>;
  ownerId: string;
  holderName: string;
  publisher: CertificatePublisher | null;
  now?: () => Date;
}) {
  const { db, ownerId } = deps;
  const now = deps.now ?? (() => new Date());

  function toCertificate(row: Selectable<AcademyCertificatesTable>): Certificate {
    const impact = ImpactListSchema.safeParse(row.impact);
    const published = row.state === "published" && row.public_slug !== null && deps.publisher !== null;
    return {
      id: row.id, trackId: row.track_id, trackTitle: row.track_title, trackVersion: row.track_version, holderName: row.holder_name,
      lessonCount: row.lesson_count, issuedAt: new Date(row.issued_at).toISOString(), state: row.state as Certificate["state"],
      verifyUrl: published ? deps.publisher!.verifyUrl(row.public_slug!) : null, impact: impact.success ? impact.data : [],
    };
  }

  async function load(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AcademyError("not_found");
    const row = await db.selectFrom("academy_certificates").selectAll().where("owner_id", "=", ownerId).where("id", "=", id).executeTakeFirst();
    if (!row) throw new AcademyError("not_found");
    return row;
  }

  return {
    async list(): Promise<Certificate[]> {
      const rows = await db.selectFrom("academy_certificates").selectAll().where("owner_id", "=", ownerId).orderBy("issued_at", "desc").limit(MAX_CERTIFICATES).execute();
      return rows.map(toCertificate);
    },

    /** Inside the passing check's transaction; a repeat completion keeps the first certificate. Private by default. */
    async issue(trx: Transaction<AcademyDatabase>, trackId: string): Promise<void> {
      const track = findTrack(trackId);
      if (!track) return;
      await trx.insertInto("academy_certificates").values({
        id: randomUUID(), owner_id: ownerId, track_id: track.id, track_title: track.title, track_version: track.version, holder_name: deps.holderName,
        lesson_count: track.lessons.length, issued_at: now(), state: "private", public_slug: null, impact: "[]",
      }).onConflict((oc) => oc.columns(["owner_id", "track_id", "track_version"]).doNothing()).execute();
    },

    /**
     * The page goes live first, then the row records it. If the row write loses a race, the fresh page is
     * revoked again, so nothing stays public that the record does not show.
     */
    async publish(id: string): Promise<Certificate> {
      const row = await load(id);
      if (row.state === "published") return toCertificate(row);
      if (row.state === "revoked") throw new AcademyError("conflict");
      if (!deps.publisher) throw new AcademyError("publish_failed");
      const slug = randomBytes(16).toString("base64url");
      try {
        await deps.publisher.publish(slug, { holderName: row.holder_name, trackTitle: row.track_title, trackVersion: row.track_version, lessonCount: row.lesson_count, issuedAt: new Date(row.issued_at).toISOString() });
      } catch (error: unknown) {
        console.warn("[academy] certificate publish failed:", error instanceof Error ? error.name : "unknown_error");
        throw new AcademyError("publish_failed");
      }
      const updated = await db.updateTable("academy_certificates").set({ state: "published", public_slug: slug })
        .where("owner_id", "=", ownerId).where("id", "=", id).where("state", "=", "private").returningAll().executeTakeFirst();
      if (!updated) {
        await deps.publisher.revoke(slug).catch((error: unknown) => {
          console.warn("[academy] orphan certificate page not revoked:", error instanceof Error ? error.name : "unknown_error");
        });
        throw new AcademyError("conflict");
      }
      return toCertificate(updated);
    },

    /** Privacy first: the public page is revoked before the record says private; a failed revoke changes nothing. */
    async unpublish(id: string): Promise<Certificate> {
      const row = await load(id);
      if (row.state !== "published" || !row.public_slug) return toCertificate(row);
      if (!deps.publisher) throw new AcademyError("publish_failed");
      try {
        await deps.publisher.revoke(row.public_slug);
      } catch (error: unknown) {
        console.warn("[academy] certificate revoke failed:", error instanceof Error ? error.name : "unknown_error");
        throw new AcademyError("publish_failed");
      }
      const updated = await db.updateTable("academy_certificates").set({ state: "private", public_slug: null })
        .where("owner_id", "=", ownerId).where("id", "=", id).where("public_slug", "=", row.public_slug).returningAll().executeTakeFirst();
      return toCertificate(updated ?? await load(id));
    },
  };
}

export type AcademyCertificates = ReturnType<typeof createAcademyCertificates>;
