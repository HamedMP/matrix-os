/**
 * Which owner each GitHub repo belongs to (spec 2730 "Platform pieces" 2-3):
 * the `factory_github_repo_links` table, created by the factory migration.
 * GitHub token minting and webhook routing read it; owners add and remove
 * links from Control Tower. A repo belongs to at most one owner (unique
 * lower-cased name), and an owner holds at most
 * `FACTORY_GITHUB_LISTING_LIMITS.linkedRepos` links.
 */
import { sql, type Kysely } from "kysely";
import { FACTORY_GITHUB_LISTING_LIMITS, type FactoryGithubRepoLink } from "@matrix-os/contracts/factory";
import type { PlatformDB } from "../db.js";
import type { FactoryGithubSource } from "./config.js";

/** `created_by` of links written from `MATRIX_FACTORY_GITHUB_SOURCES`. */
export const FACTORY_REPO_LINK_SEED_ACTOR = "env-seed";

type LinksDb = {
  factory_github_repo_links: {
    owner_clerk_user_id: string; repo: string; repo_key: string; installation_id: string | number; created_by: string;
    created_at: Date | string;
  };
};

const links = (db: PlatformDB) => db.executor as unknown as Kysely<LinksDb>;
const iso = (value: Date | string) => (value instanceof Date ? value : new Date(value)).toISOString();

export type FactoryRepoLinkOutcome =
  | { kind: "linked"; link: FactoryGithubRepoLink; duplicate: boolean }
  | { kind: "taken" }
  | { kind: "limit" };

export interface FactoryGithubRepoLinkStore {
  /** The owner a repo is linked to (case-insensitive), for token minting and webhook routing. */
  findByRepo(repo: string): Promise<FactoryGithubSource | undefined>;
  list(ownerClerkUserId: string): Promise<FactoryGithubRepoLink[]>;
  link(input: { ownerClerkUserId: string; repo: string; installationId: number; createdBy: string; now: Date }): Promise<FactoryRepoLinkOutcome>;
  unlink(ownerClerkUserId: string, repo: string): Promise<boolean>;
  /** Writes `MATRIX_FACTORY_GITHUB_SOURCES` links that are not there yet; never moves an existing link. */
  seed(sources: readonly FactoryGithubSource[], now: Date): Promise<number>;
}

export function createFactoryGithubRepoLinkStore(db: PlatformDB): FactoryGithubRepoLinkStore {
  return {
    async findByRepo(repo) {
      await db.ready;
      const row = await links(db).selectFrom("factory_github_repo_links")
        .select(["owner_clerk_user_id", "repo", "installation_id"])
        .where("repo_key", "=", repo.toLowerCase())
        .executeTakeFirst();
      return row ? { ownerClerkUserId: row.owner_clerk_user_id, repo: row.repo, installationId: Number(row.installation_id) } : undefined;
    },

    async list(ownerClerkUserId) {
      await db.ready;
      const rows = await links(db).selectFrom("factory_github_repo_links")
        .select(["repo", "installation_id", "created_at"])
        .where("owner_clerk_user_id", "=", ownerClerkUserId)
        .orderBy("repo_key")
        .limit(FACTORY_GITHUB_LISTING_LIMITS.linkedRepos)
        .execute();
      return rows.map((row) => ({ repo: row.repo, installationId: Number(row.installation_id), createdAt: iso(row.created_at) }));
    },

    async link(input) {
      await db.ready;
      const repoKey = input.repo.toLowerCase();
      return db.transaction(async (trx) => {
        // Serializes one owner's links so the cap holds under concurrent requests.
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`factory-repo-links:${input.ownerClerkUserId}`}, 0))`.execute(trx.executor);
        const existing = await links(trx).selectFrom("factory_github_repo_links")
          .select(["owner_clerk_user_id", "repo", "installation_id", "created_at"])
          .where("repo_key", "=", repoKey).executeTakeFirst();
        if (existing) {
          if (existing.owner_clerk_user_id !== input.ownerClerkUserId) return { kind: "taken" as const };
          // A reinstalled app answers with a new installation; keep the verified one so tokens work again.
          if (Number(existing.installation_id) !== input.installationId) {
            await links(trx).updateTable("factory_github_repo_links").set({ installation_id: input.installationId })
              .where("owner_clerk_user_id", "=", input.ownerClerkUserId).where("repo_key", "=", repoKey).execute();
          }
          return {
            kind: "linked" as const, duplicate: true,
            link: { repo: existing.repo, installationId: input.installationId, createdAt: iso(existing.created_at) },
          };
        }
        const count = await links(trx).selectFrom("factory_github_repo_links").select(sql<string>`count(*)`.as("count"))
          .where("owner_clerk_user_id", "=", input.ownerClerkUserId).executeTakeFirst();
        if (Number(count?.count ?? 0) >= FACTORY_GITHUB_LISTING_LIMITS.linkedRepos) return { kind: "limit" as const };
        const inserted = await links(trx).insertInto("factory_github_repo_links").values({
          owner_clerk_user_id: input.ownerClerkUserId, repo: input.repo, repo_key: repoKey, installation_id: input.installationId,
          created_by: input.createdBy, created_at: input.now.toISOString(),
        }).onConflict((oc) => oc.constraint("factory_github_repo_links_repo_key_unique").doNothing())
          .returning(["repo", "installation_id", "created_at"]).executeTakeFirst();
        // Another owner linked it between the read and the insert.
        if (!inserted) return { kind: "taken" as const };
        return {
          kind: "linked" as const, duplicate: false,
          link: { repo: inserted.repo, installationId: Number(inserted.installation_id), createdAt: iso(inserted.created_at) },
        };
      });
    },

    async unlink(ownerClerkUserId, repo) {
      await db.ready;
      const removed = await links(db).deleteFrom("factory_github_repo_links")
        .where("owner_clerk_user_id", "=", ownerClerkUserId).where("repo_key", "=", repo.toLowerCase())
        .returning("repo").executeTakeFirst();
      return Boolean(removed);
    },

    async seed(sources, now) {
      if (sources.length === 0) return 0;
      await db.ready;
      const rows = await links(db).insertInto("factory_github_repo_links").values(sources.map((source) => ({
        owner_clerk_user_id: source.ownerClerkUserId, repo: source.repo, repo_key: source.repo.toLowerCase(),
        installation_id: source.installationId, created_by: FACTORY_REPO_LINK_SEED_ACTOR, created_at: now.toISOString(),
      }))).onConflict((oc) => oc.doNothing()).returning("repo").execute();
      return rows.length;
    },
  };
}
