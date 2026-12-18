import { appOrigin } from "./origins.js";
import { createPostHogRestConnectChoice } from "./posthog-rest-connect-choice.js";
import { POSTHOG_REST_REGION, type PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import { createPostHogRestOAuth, type PostHogRestStore } from "./posthog-rest-oauth.js";
import { createPostHogRestBroker } from "./posthog-rest-broker.js";
import type { BokioCredentialCrypto } from "./bokio-oauth.js";

export function createPostHogRestStartup(options: {
  db: PostHogRestStore;
  credentialCrypto: BokioCredentialCrypto;
  encryptionKey: Buffer;
  redirectUri: string;
  assertAllowed(input: { userId: string; serverUrl: string; toolName: string }): Promise<void>;
  env: NodeJS.ProcessEnv;
  fetcher?: typeof fetch;
}) {
  const clients: Partial<Record<PostHogRestRegion, { clientId: string; clientSecret: string }>> = {};
  for (const region of POSTHOG_REST_REGION.options) {
    const envPrefix = `POSTHOG_REST_${region.toUpperCase()}`;
    const clientId = options.env[`${envPrefix}_CLIENT_ID`];
    const clientSecret = options.env[`${envPrefix}_CLIENT_SECRET`];
    if (clientId && clientSecret) clients[region] = { clientId, clientSecret };
  }
  const oauth = createPostHogRestOAuth({ ...options, clients });
  const choice = Object.keys(clients).length
    ? createPostHogRestConnectChoice({ ...options, configured: oauth.configured, origin: appOrigin(options.env) })
    : undefined;
  const broker = createPostHogRestBroker({ db: options.db, oauth, choice, assertAllowed: options.assertAllowed, fetcher: options.fetcher });
  return { oauth, broker, core: { configured: oauth.configured, call: broker.callApproved } };
}
