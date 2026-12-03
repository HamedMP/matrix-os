import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod/v4";
import { POSTHOG_REST_AUTHORIZE_PATH, POSTHOG_REST_CHOICE_STATE } from "@matrix-os/contracts/integration-marketplace";
import { POSTHOG_REST_REGION, type PostHogRestRegion } from "@matrix-os/contracts/posthog-rest-integration";
import type { BokioCredentialCrypto } from "./bokio-oauth.js";
import { PostHogRestError } from "./posthog-rest.js";

const label = z.string().trim().min(1).max(100).optional();
const stateSchema = z.strictObject({ kind: z.literal("posthog_rest_choice"), owner: z.uuid(), label,
  until: z.number().int(), nonce: z.string().regex(/^[A-Za-z0-9_-]{32}$/) });

export function createPostHogRestConnectChoice(options: { credentialCrypto: BokioCredentialCrypto; encryptionKey: Buffer;
  configured(region: PostHogRestRegion): boolean; origin: string; now?: () => number }) {
  const { credentialCrypto, encryptionKey } = options;
  const origin = new URL(options.origin);
  if (origin.protocol !== "https:" || origin.origin !== options.origin) throw new PostHogRestError("invalid");
  const now = options.now ?? Date.now;
  const regions = () => POSTHOG_REST_REGION.options.filter(options.configured);
  function read(owner: string, state: string) {
    if (!regions().length || state.length > 1024 || !POSTHOG_REST_CHOICE_STATE.test(state)) throw new PostHogRestError("invalid");
    const request = stateSchema.parse(credentialCrypto.decryptCustomMcpOAuthState(state, encryptionKey));
    if (request.owner !== owner || request.until <= now()) throw new PostHogRestError("forbidden");
    return request;
  }
  function proofFor(state: string) {
    return createHmac("sha256", encryptionKey).update("posthog-rest-choice\0").update(state).digest("base64url");
  }
  return {
    origin: origin.origin,
    begin(owner: string, requestedLabel?: string): { url: string } | null {
      if (!regions().length) return null;
      const state = credentialCrypto.encryptCustomMcpOAuthState({ kind: "posthog_rest_choice", owner, label: label.parse(requestedLabel),
        until: now() + 10 * 60_000, nonce: randomBytes(24).toString("base64url") }, encryptionKey);
      const url = new URL(POSTHOG_REST_AUTHORIZE_PATH, origin);
      url.searchParams.set("state", state);
      return { url: url.href };
    },
    render(owner: string, state: string) {
      read(owner, state);
      return { regions: regions(), proof: proofFor(state) };
    },
    authorize(owner: string, state: string, proof: string, method: PostHogRestRegion | "mcp") {
      const request = read(owner, state);
      const expected = proofFor(state);
      if ((method !== "mcp" && !options.configured(method)) || proof.length !== expected.length
        || !timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) throw new PostHogRestError("forbidden");
      return request.label;
    },
  };
}

export type PostHogRestConnectChoice = ReturnType<typeof createPostHogRestConnectChoice>;
