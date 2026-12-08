/**
 * WS-11 platform composition (spec 2789 §10). Builds the Team routes over the
 * organization projection that collaboration bootstrap already owns. Without
 * that projection (collaboration fail-closed) every Team route answers 503,
 * because missing configuration is not "not found".
 */
import { Hono } from "hono";
import type { ActorResolver } from "../organizations/actor.js";
import { createOrgOwnership, type OrgOwnership } from "../organizations/ownership.js";
import type { PlatformOrganizations } from "../organizations/wiring.js";
import type { ServerFeatureFlags } from "../feature-flags/server-flags.js";
import { createTeamOrgGate, type TeamOrgGate } from "./feature-gate.js";
import { createTeamRosterRoutes } from "./roster-routes.js";
import type { TeamMemberProfile } from "./roster-read.js";

export interface TeamOrgComposition {
  routes: Hono;
  gate: TeamOrgGate;
  /** Null while the organization projection is unavailable. */
  orgOwnership: OrgOwnership | null;
  shutdown(): Promise<void>;
}

export function createTeamOrg(options: {
  env: NodeJS.ProcessEnv;
  flags?: ServerFeatureFlags;
  organizations?: Pick<PlatformOrganizations, "repository" | "projection">;
  resolveActor: ActorResolver;
  resolveMemberProfiles?(actorIds: readonly string[]): Promise<Map<string, TeamMemberProfile>>;
}): TeamOrgComposition {
  const gate = createTeamOrgGate({ env: options.env, ...(options.flags ? { flags: options.flags } : {}) });
  const routes = new Hono();
  const organizations = options.organizations;
  routes.route("/", createTeamRosterRoutes({
    gate,
    resolveActor: options.resolveActor,
    // Without a Clerk upstream the projection can't verify anyone: that is missing configuration (503),
    // never "not a member" (404), which would make the client clear a loaded roster.
    available: Boolean(organizations) && organizations?.projection.describe?.().upstream !== false,
    repository: organizations?.repository ?? unavailableRepository,
    projection: organizations?.projection ?? { isCurrentMember: async () => false },
    ...(options.resolveMemberProfiles ? { resolveMemberProfiles: options.resolveMemberProfiles } : {}),
  }));
  return {
    routes,
    gate,
    orgOwnership: organizations ? createOrgOwnership(organizations.repository) : null,
    async shutdown() {
      // A1 owns no timers; later layers stop their sweepers here.
    },
  };
}

const unavailable = async (): Promise<never> => {
  throw new Error("Organization projection unavailable");
};

const unavailableRepository = {
  getMembership: unavailable,
  getOrganization: unavailable,
  listMembers: unavailable,
  listMemberCounts: unavailable,
};
