/**
 * The default factory access port: the request principal is the caller; the
 * owner sees every project, and anyone else is a member only of the projects
 * `memberProjects` grants them (spec 2689 project access). Without that lookup
 * only the owner can use the factory.
 */
import type { Context } from "hono";
import { InvalidRequestPrincipalError, SAFE_PRINCIPAL_USER_ID, getOptionalRequestPrincipal } from "../../request-principal.js";
import type { FactoryAccessPort, FactoryCaller } from "./types.js";

export function createPrincipalAccess(options: {
  ownerId: string;
  /** Project ids a non-owner may steer; omitted means none. */
  memberProjects?(userId: string): Promise<readonly string[]>;
  /** Override for tests and in-process callers. */
  principal?(c: Context): { userId: string } | null;
}): FactoryAccessPort {
  return {
    async caller(c: Context): Promise<FactoryCaller | null> {
      let principal: { userId: string } | null;
      try {
        principal = options.principal ? options.principal(c) : getOptionalRequestPrincipal(c);
      } catch (error) {
        // An invalid credential is unauthenticated; a misconfigured auth context stays a server error.
        if (error instanceof InvalidRequestPrincipalError) return null;
        throw error;
      }
      if (!principal || !SAFE_PRINCIPAL_USER_ID.test(principal.userId)) return null;
      return { userId: principal.userId, actor: `user:${principal.userId}`, owner: principal.userId === options.ownerId };
    },
    async projectIds(caller) {
      if (caller.owner) return "all";
      return options.memberProjects ? options.memberProjects(caller.userId) : [];
    },
  };
}
