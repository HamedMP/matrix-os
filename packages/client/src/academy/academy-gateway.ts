import { MatrixClientError } from "../errors.js";
import type { GatewayNamespaces, PlatformNamespaces } from "../namespaces.js";
import type { AcademyClient, AcademyOrgClient } from "./academy-client.js";

/** The generated `academy.*` gateway namespace (`client.academy` or `client.computer(slot).academy`). */
export type AcademyGateway = Pick<GatewayNamespaces, "academy">;

/** {@link AcademyClient} over the `academy.*` App OS operations; results are projected through the contracts. */
export function academyClientFrom(gateway: AcademyGateway): AcademyClient {
  const academy = gateway.academy;
  return {
    home: (options) => academy.home({}, options),
    profile: (options) => academy.profile.get({}, options),
    picks: { dismiss: async (input, options) => { await academy.picks.dismiss(input, options); } },
    tracks: {
      list: async (options) => (await academy.tracks.list({}, options)).tracks,
      get: (input, options) => academy.tracks.get(input, options),
    },
    lessons: { start: async (input, options) => (await academy.lessons.start(input, options)).run },
    runs: {
      check: async (input, options) => (await academy.runs.check(input, options)).check,
      keep: async (input, options) => (await academy.runs.keep(input, options)).run,
      discard: async (input, options) => { await academy.runs.discard(input, options); },
    },
    certificates: {
      list: async (options) => (await academy.certificates.list({}, options)).certificates,
      publish: async (input, options) => (await academy.certificates.publish(input, options)).certificate,
      unpublish: async (input, options) => (await academy.certificates.unpublish(input, options)).certificate,
    },
    history: {
      sources: async (options) => (await academy.history.sources({}, options)).sources,
      status: (options) => academy.history.status({}, options),
      upload: (input, options) => academy.history.upload(input, options),
    },
    settings: {
      get: (options) => academy.settings.get({}, options),
      put: (input, options) => academy.settings.put(input, options),
    },
  };
}

/** The generated `academy.org.*` platform namespace (`client.academy.org`). */
export type AcademyOrgGateway = { academy: Pick<PlatformNamespaces["academy"], "org"> };

/** {@link AcademyOrgClient} over the platform's `academy.org.*` operations (org admins only). */
export function academyOrgClientFrom(platform: AcademyOrgGateway): AcademyOrgClient {
  const org = platform.academy.org;
  return {
    overview: (input, options) => org.overview(input, options),
    assignments: {
      list: async (input, options) => (await org.assignments.list(input, options)).assignments,
      create: (input, options) => org.assignments.create(input, options),
      // Rabbit nudges need the member push path (spec 2796 §9); until then there is nothing to send.
      nudge: async () => { throw new MatrixClientError("unavailable"); },
    },
    plans: { get: async (input, options) => (await org.plans.get(input, options)).plan },
  };
}
