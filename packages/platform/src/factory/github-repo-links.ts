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
import { AccountDeletionAdmissionError, withAccountDeletionAdmission } from "../account-deletion/admission.js";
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
  | { kind: "limit" }
  /** The owner's account is being deleted; no new links. */
  | { kind: "refused" };

export interface FactoryGithubRepoLinkStore {
  /** The owner a repo is linked to (case-insensitive), for token minting and webhook routing. */
  findByRepo(repo: string): Promise<FactoryGithubSource | undefined>;
  list(ownerClerkUserId: string): Promise<FactoryGithubRepoLink[]>;
  link(input: { ownerClerkUserId: string; repo: string; installationId: number; createdBy: string; now: Date }): Promise<FactoryRepoLinkOutcome>;
  unlink(ownerClerkUserId: string, repo: string): Promise<boolean>;
  /** Writes `MATRIX_FACTORY_GITHUB_SOURCES` links that are not there yet; never moves an existing link. */
  seed(sources: readonly FactoryGithubSource[], now: Date): Promise<number>;
}

export function createFactoryGithubRepoLinkStore(db: PlatformDB, options: { env?: NodeJS.ProcessEnv } = {}): FactoryGithubRepoLinkStore {
  const env = options.env ?? process.env;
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
      // Under the account-deletion owner fence: erasure waits for an admitted link and then removes it,
      // and once deletion has started no new link is written (it would outlive the erasure).
      try {
        return await withAccountDeletionAdmission(db, input.ownerClerkUserId, (trx) => linkWithin(trx, input, repoKey), env);
      } catch (error: unknown) {
        if (error instanceof AccountDeletionAdmissionError) return { kind: "refused" };
        throw error;
      }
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
      const byOwner = new Map<string, FactoryGithubSource[]>();
      for (const source of sources) byOwner.set(source.ownerClerkUserId, [...(byOwner.get(source.ownerClerkUserId) ?? []), source]);
      let written = 0;
      for (const [owner, owned] of byOwner) {
        // Under the account-deletion fence too: a restart must not restore an erased owner's repo claims.
        try {
          written += await withAccountDeletionAdmission(db, owner, (trx) => seedWithin(trx, owner, owned, now), env);
        } catch (error: unknown) {
          if (!(error instanceof AccountDeletionAdmissionError)) throw error;
        }
      }
      return written;
    },
  };
}

type LinkInput = Parameters<FactoryGithubRepoLinkStore["link"]>[0];

/** Serializes one owner's link writes so the per-owner cap holds under concurrent writers. */
async function lockOwnerLinks(trx: PlatformDB, ownerClerkUserId: string): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`factory-repo-links:${ownerClerkUserId}`}, 0))`.execute(trx.executor);
}

async function countOwnerLinks(trx: PlatformDB, ownerClerkUserId: string): Promise<number> {
  const count = await links(trx).selectFrom("factory_github_repo_links").select(sql<string>`count(*)`.as("count"))
    .where("owner_clerk_user_id", "=", ownerClerkUserId).executeTakeFirst();
  return Number(count?.count ?? 0);
}

/**
 * Runs inside the owner's account-deletion admission transaction. Seeds stop at the per-owner
 * cap like Control Tower links do, so `list()` always shows every repo tokens and webhooks use.
 */
async function seedWithin(trx: PlatformDB, owner: string, owned: readonly FactoryGithubSource[], now: Date): Promise<number> {
  await lockOwnerLinks(trx, owner);
  let count = await countOwnerLinks(trx, owner);
  let written = 0;
  for (const source of owned) {
    if (count >= FACTORY_GITHUB_LISTING_LIMITS.linkedRepos) break;
    const inserted = await links(trx).insertInto("factory_github_repo_links").values({
      owner_clerk_user_id: source.ownerClerkUserId, repo: source.repo, repo_key: source.repo.toLowerCase(),
      installation_id: source.installationId, created_by: FACTORY_REPO_LINK_SEED_ACTOR, created_at: now.toISOString(),
    }).onConflict((oc) => oc.doNothing()).returning("repo").executeTakeFirst();
    if (inserted) { count += 1; written += 1; }
  }
  return written;
}

/** Runs inside the owner's account-deletion admission transaction. */
async function linkWithin(trx: PlatformDB, input: LinkInput, repoKey: string): Promise<FactoryRepoLinkOutcome> {
  await lockOwnerLinks(trx, input.ownerClerkUserId);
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
  if (await countOwnerLinks(trx, input.ownerClerkUserId) >= FACTORY_GITHUB_LISTING_LIMITS.linkedRepos) return { kind: "limit" as const };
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
}
