import type { Context } from "hono";
import { getOptionalRequestPrincipal, isRequestPrincipalError, type RequestPrincipal } from "../request-principal.js";
import { DiscoveryError } from "./errors.js";

export type DiscoveryRole = "admin" | "member";

export interface DiscoveryActor {
  actorId: string;
  role: DiscoveryRole;
}

export type DiscoveryPrincipalResolver = (c: Context) => DiscoveryActor;

/**
 * swarm-stub: resolveOrgPrincipal(actorId, orgId) from WS-11.
 * Until the org host lands, the host computer's owner administers every
 * programme on it. Other authenticated principals get the member role
 * so they can respond to their own invitations. Planning reads require admin.
 */
export function createOwnerPrincipalResolver(options: { ownerIds: readonly string[]; getPrincipal?: (c: Context) => RequestPrincipal | null }): DiscoveryPrincipalResolver {
  const owners = new Set(options.ownerIds);
  return (c) => {
    let principal: RequestPrincipal | null;
    try {
      principal = (options.getPrincipal ?? ((ctx) => getOptionalRequestPrincipal(ctx)))(c);
    } catch (error: unknown) {
      if (isRequestPrincipalError(error)) throw new DiscoveryError("unauthorized");
      throw error;
    }
    if (!principal) throw new DiscoveryError("unauthorized");
    const isOwner =
      owners.has(principal.userId) ||
      (owners.size === 0 && (principal.source === "configured-container" || principal.source === "dev-default"));
    return { actorId: principal.userId, role: isOwner ? "admin" : "member" };
  };
}

export function requireAdmin(actor: DiscoveryActor): DiscoveryActor {
  if (actor.role !== "admin") throw new DiscoveryError("forbidden");
  return actor;
}
