import type { AcademyClient, AcademyOrgClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import { createAcademyFixtureClient, createAcademyOrgFixtureClient } from "./fixture-client.js";

/** WS-18 flags (spec 2796). Teams and workshops are child flags of `studio_v2_academy`. */
export const ACADEMY_FLAG = "studio_v2_academy";
export const ACADEMY_TEAMS_FLAG = "studio_v2_academy_teams";
export const ACADEMY_BUILTIN_PATH = "__academy__";
export const ACADEMY_TITLE = "Academy";

let personal: AcademyClient | null = null;
let org: AcademyOrgClient | null = null;

// swarm-stub: replace with `client.computer(slot).academy.*` / `client.org(orgId).academy.*` when the routes land.
export function academyClient(): AcademyClient {
  personal ??= createAcademyFixtureClient({ latencyMs: 120 });
  return personal;
}

export function academyOrgClient(): AcademyOrgClient {
  org ??= createAcademyOrgFixtureClient({ latencyMs: 120 });
  return org;
}

export function academyTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: ACADEMY_BUILTIN_PATH };
}
