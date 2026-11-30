/**
 * Manual person links on the owner's computer (spec 2730 "Who can do what"):
 * a Matrix person's GitHub login (verified for write access on the factory's
 * repos) and the owner's manual Linear user for a member whose emails differ.
 * Membership resolution reads them next to the automatic matches. A login or
 * a Linear user links to at most one person (`link_taken`).
 */
import type { Selectable } from "kysely";
import { isUniqueViolation, storeError } from "./base.js";
import { FactoryRunnerStore } from "./runner-store.js";
import type { FactoryDatabase } from "./schema.js";

export type PersonLinkRow = Selectable<FactoryDatabase["factory_person_links"]>;

export interface GithubLinkInput {
  login: string;
  /** The permission the platform reported at verification, or null when it could not be learned. */
  permission: string | null;
  /** Write, maintain or admin on every factory repo checked. */
  writer: boolean;
  by: string;
}

export interface LinearLinkInput {
  organizationId: string;
  linearUserId: string;
  displayName: string;
  by: string;
}

const PERSON_LINKS_LIMIT = 500;

export class FactoryPeopleStore extends FactoryRunnerStore {
  async getPersonLink(userId: string): Promise<PersonLinkRow | undefined> {
    return this.db.selectFrom("factory_person_links").selectAll().where("user_id", "=", userId).executeTakeFirst();
  }

  async listPersonLinks(userIds: readonly string[]): Promise<PersonLinkRow[]> {
    if (userIds.length === 0) return [];
    return this.db.selectFrom("factory_person_links").selectAll()
      .where("user_id", "in", [...userIds].slice(0, PERSON_LINKS_LIMIT)).orderBy("user_id").execute();
  }

  async findPersonByGithubLogin(login: string): Promise<PersonLinkRow | undefined> {
    return this.db.selectFrom("factory_person_links").selectAll()
      .where((eb) => eb(eb.fn("lower", ["github_login"]), "=", login.toLowerCase())).executeTakeFirst();
  }

  /** The person a Linear user is manually linked to; without a workspace id, any workspace (Linear user ids are UUIDs). */
  async findPersonByLinearUser(organizationId: string | null, linearUserId: string): Promise<PersonLinkRow | undefined> {
    let query = this.db.selectFrom("factory_person_links").selectAll().where("linear_user_id", "=", linearUserId);
    if (organizationId) query = query.where("linear_organization_id", "=", organizationId);
    return query.orderBy("user_id").limit(1).executeTakeFirst();
  }

  /** Set (or with null, remove) a person's GitHub login. */
  async setGithubLink(userId: string, link: GithubLinkInput | null): Promise<PersonLinkRow | undefined> {
    const values = link
      ? { github_login: link.login, github_permission: link.permission, github_writer: link.writer, github_verified_at: this.now() }
      : { github_login: null, github_permission: null, github_writer: false, github_verified_at: null };
    return this.writeLink(userId, values, link?.by ?? null);
  }

  /** Set (or with null, remove) the owner's manual Linear user for a person. */
  async setLinearLink(userId: string, link: LinearLinkInput | null): Promise<PersonLinkRow | undefined> {
    const values = link
      ? { linear_organization_id: link.organizationId, linear_user_id: link.linearUserId, linear_display_name: link.displayName.slice(0, 120) }
      : { linear_organization_id: null, linear_user_id: null, linear_display_name: null };
    return this.writeLink(userId, values, link?.by ?? null);
  }

  /** One upsert (or a delete once neither link is left), so concurrent edits of the two links never lose each other. */
  private async writeLink(
    userId: string,
    values: Partial<Omit<PersonLinkRow, "user_id" | "updated_by" | "updated_at">>,
    by: string | null,
  ): Promise<PersonLinkRow | undefined> {
    return this.tx(async (trx) => {
      if (by === null) {
        await trx.updateTable("factory_person_links").set({ ...values, updated_at: this.now() }).where("user_id", "=", userId).execute();
        // A person with neither link left has no row.
        const gone = await trx.deleteFrom("factory_person_links").where("user_id", "=", userId)
          .where("github_login", "is", null).where("linear_user_id", "is", null).executeTakeFirst();
        if (Number(gone.numDeletedRows) > 0) return undefined;
        return trx.selectFrom("factory_person_links").selectAll().where("user_id", "=", userId).executeTakeFirst();
      }
      try {
        return await trx.insertInto("factory_person_links")
          .values({ user_id: userId, ...values, updated_by: by, updated_at: this.now() })
          .onConflict((conflict) => conflict.column("user_id").doUpdateSet({ ...values, updated_by: by, updated_at: this.now() }))
          .returningAll().executeTakeFirstOrThrow();
      } catch (error) {
        if (isUniqueViolation(error)) throw storeError("link_taken", 409);
        throw error;
      }
    });
  }
}
