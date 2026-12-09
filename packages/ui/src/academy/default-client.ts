import { academyClientFrom, MatrixClientError, type AcademyClient, type AcademyGateway, type AcademyOrgClient, type AcademyWorkshopClient } from "@matrix-os/client";
import { STUDIO_LOCAL_COMPUTER_ID, type StudioTabRef } from "@matrix-os/contracts/studio";
import type { StudioHost } from "../studio/registry/studio-host.js";
import { createAcademyOrgFixtureClient, createAcademyWorkshopFixtureClient } from "./fixture-client.js";

/** WS-18 flags (spec 2796). Teams and workshops are child flags of `studio_v2_academy`. */
export const ACADEMY_FLAG = "studio_v2_academy";
export const ACADEMY_TEAMS_FLAG = "studio_v2_academy_teams";
export const ACADEMY_WORKSHOPS_FLAG = "studio_v2_academy_workshops";
export const ACADEMY_BUILTIN_PATH = "__academy__";
export const ACADEMY_TITLE = "Academy";

let personal: AcademyClient | null = null;
let gateway: AcademyGateway | null = null;
let org: AcademyOrgClient | null = null;
let workshops: AcademyWorkshopClient | null = null;
let host: StudioHost | null = null;
let epoch = 0;

const unavailable = async (): Promise<never> => { throw new MatrixClientError("unavailable"); };
/** Until a host binds its Matrix client every call fails closed ("Academy unavailable"), never fake data. */
const UNBOUND_CLIENT: AcademyClient = {
  home: unavailable, profile: unavailable, picks: { dismiss: unavailable }, tracks: { list: unavailable, get: unavailable },
  lessons: { start: unavailable }, runs: { check: unavailable, keep: unavailable, discard: unavailable },
  certificates: { list: unavailable, publish: unavailable, unpublish: unavailable },
  history: { sources: unavailable, status: unavailable, upload: unavailable }, settings: { get: unavailable, put: unavailable },
};

/**
 * The host's Matrix client for the computer Academy runs on (Web: the same-origin client; Electron: the
 * signed-in computer's client, rebound on sign-in and computer switch).
 */
export function setAcademyGateway(next: AcademyGateway | null): void {
  if (next === gateway) return;
  gateway = next;
  personal = null;
  epoch += 1;
}

/** Changes whenever the bound computer changes, so a mounted Academy remounts against it. */
export function academyClientEpoch(): number {
  return epoch;
}

/** `client.academy.*` on the bound computer (spec 2796 §8). */
export function academyClient(): AcademyClient {
  personal ??= gateway ? academyClientFrom(gateway) : UNBOUND_CLIENT;
  return personal;
}

// swarm-stub: `academyOrgClientFrom(client)` (platform `academy.org.*`) once WS-11's active organization reaches
// Academy; the surface has no org id to pass until then.
export function academyOrgClient(): AcademyOrgClient {
  org ??= createAcademyOrgFixtureClient({ latencyMs: 120 });
  return org;
}

/** Live workshops stay on the fixture until the workshop service exists (spec 2796 §11). */
export function academyWorkshopClient(): AcademyWorkshopClient {
  workshops ??= createAcademyWorkshopFixtureClient({ latencyMs: 120 });
  return workshops;
}

/** The Studio host Academy registered with, so the surface can open Settings › Academy. */
export function setAcademyHost(next: StudioHost | null): void {
  host = next;
}

export function academyHost(): StudioHost | null {
  return host;
}

export function academyTabRef(computerId: string = STUDIO_LOCAL_COMPUTER_ID): StudioTabRef {
  return { kind: "builtin", computerId, path: ACADEMY_BUILTIN_PATH };
}
