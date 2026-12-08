/**
 * WS-11 server-side flag reader on the platform (spec 2789 §10).
 *
 * swarm-stub: featureGate from WS-2 (platform twin of
 * `packages/gateway/src/public-api/feature-gate.ts`, spec 2773 F1; flags from
 * `@matrix-os/contracts/public-api` STUDIO_V2_FLAGS). Mirrors that contract so
 * the swap is mechanical: snake_case flag names, a flag is on only when it and
 * every parent up to `studio_v2` are on, and per flag the order is
 * `MATRIX_FLAGS` dev override (`all`, `name`, `-name`) → platform PostHog value
 * → off. A closed gate answers 503 `unavailable`, never 404.
 */
import {
  PLATFORM_FEATURE_FLAGS,
  resolveRuntimeSwitch,
  type PlatformFeatureFlag,
  type ServerFeatureFlags,
} from "../feature-flags/server-flags.js";

/** The WS-11 slice of STUDIO_V2_FLAGS (same names and parents). */
const TEAM_ORG_FLAGS = {
  studio_v2: { parent: null, posthogKey: PLATFORM_FEATURE_FLAGS.studioV2 },
  studio_v2_team_org: { parent: "studio_v2", posthogKey: PLATFORM_FEATURE_FLAGS.studioV2TeamOrg },
  team_invite_links: { parent: "studio_v2_team_org", posthogKey: PLATFORM_FEATURE_FLAGS.teamInviteLinks },
  org_apps: { parent: "studio_v2_team_org", posthogKey: PLATFORM_FEATURE_FLAGS.orgApps },
  org_app_roles: { parent: "studio_v2_team_org", posthogKey: PLATFORM_FEATURE_FLAGS.orgAppRoles },
  org_connectors: { parent: "studio_v2_team_org", posthogKey: PLATFORM_FEATURE_FLAGS.orgConnectors },
  task_sources: { parent: "studio_v2_team_org", posthogKey: PLATFORM_FEATURE_FLAGS.taskSources },
  fde_fleets: { parent: "studio_v2_team_org", posthogKey: PLATFORM_FEATURE_FLAGS.fdeFleets },
} as const satisfies Record<string, { parent: string | null; posthogKey: PlatformFeatureFlag }>;

export type TeamOrgFlag = keyof typeof TEAM_ORG_FLAGS;
const TEAM_ORG_FLAG_NAMES = Object.keys(TEAM_ORG_FLAGS) as TeamOrgFlag[];

export interface TeamOrgGate {
  /** True only when `flag` and every parent up to `studio_v2` are on for the subject. */
  isEnabled(flag: TeamOrgFlag, subjectId: string): Promise<boolean>;
}

const MAX_MATRIX_FLAGS_ENV_CHARS = 4096;

/** Same grammar as WS-2 `parseMatrixFlagsEnv`: comma list, `all`, `-name` forces off; unknown names ignored. */
export function parseTeamOrgDevFlags(value: string | undefined): Partial<Record<TeamOrgFlag, boolean>> {
  const values: Partial<Record<TeamOrgFlag, boolean>> = {};
  if (!value) return values;
  for (const raw of value.slice(0, MAX_MATRIX_FLAGS_ENV_CHARS).split(",")) {
    const item = raw.trim();
    if (!item) continue;
    const off = item.startsWith("-");
    const name = off ? item.slice(1) : item;
    if (name === "all") {
      // `all` never turns on a kill switch (program D19): those only by explicit name.
      for (const flag of TEAM_ORG_FLAG_NAMES) if (!flag.endsWith("_kill")) values[flag] = !off;
    } else if (Object.hasOwn(TEAM_ORG_FLAGS, name)) values[name as TeamOrgFlag] = !off;
  }
  return values;
}

function chain(flag: TeamOrgFlag): TeamOrgFlag[] {
  const result: TeamOrgFlag[] = [];
  let current: TeamOrgFlag | null = flag;
  while (current !== null && result.length <= TEAM_ORG_FLAG_NAMES.length) {
    result.push(current);
    current = TEAM_ORG_FLAGS[current].parent;
  }
  return result;
}

export function createTeamOrgGate(options: { env: Readonly<Record<string, string | undefined>>; flags?: ServerFeatureFlags }): TeamOrgGate {
  const devOverride = parseTeamOrgDevFlags(options.env.MATRIX_FLAGS);
  const own = async (flag: TeamOrgFlag, subjectId: string): Promise<boolean> => {
    const dev = devOverride[flag];
    if (dev !== undefined) return dev;
    return resolveRuntimeSwitch(
      options.flags,
      { flag: TEAM_ORG_FLAGS[flag].posthogKey, whenUnconfigured: false, whenUnknown: false },
      { distinctId: subjectId },
    );
  };
  return {
    async isEnabled(flag, subjectId) {
      for (const link of chain(flag)) {
        if (!(await own(link, subjectId))) return false;
      }
      return true;
    },
  };
}
