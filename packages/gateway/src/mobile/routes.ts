import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import {
  MOBILE_ACTION_CLOCK_SKEW_MS,
  MobileActionRequestSchema,
  MobileCapabilitiesRequestSchema,
  type MobileActionResult,
  type MobileErrorCode,
} from "@matrix-os/contracts/mobile";

import {
  isInteractiveOwnerPrincipal,
  isRequestPrincipalError,
  mapRequestPrincipalError,
  requireRequestPrincipal,
} from "../request-principal.js";
import type { ActionTokenStore, DeviceStore } from "./action-tokens.js";
import { staleDecisionOf, type ApprovalDecisionPort } from "./approval-port.js";
import { base64UrlToBuffer, clientRequestIdForToken, sha256Hex, verifyDeviceProof } from "./device-proof.js";
import type { MobileFeatureGate } from "./feature-gate.js";
import type { RateLimiter } from "./rate-limit.js";

export const MOBILE_ACTIONS_PATH = "/api/mobile/actions";
export const MOBILE_CAPABILITIES_PATH = "/api/mobile/devices/capabilities";

export interface MobileRouteDeps {
  tokens: ActionTokenStore;
  devices: DeviceStore;
  approvals: () => ApprovalDecisionPort | null;
  gate: MobileFeatureGate;
  perToken: RateLimiter;
  perOwner: RateLimiter;
  /** This computer's owners; other principals get 404 on owner routes. */
  ownerIds: readonly string[];
  isClosed: () => boolean;
  now?: () => number;
}

function fail(c: Context, status: 400 | 401 | 404 | 429 | 503, code: MobileErrorCode) {
  return c.json({ error: code }, status);
}

async function readJson(c: Context): Promise<unknown> {
  try {
    return await c.req.json();
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) console.warn("[mobile] request body unreadable", error instanceof Error ? error.name : typeof error);
    return undefined;
  }
}

export function registerMobileRoutes(app: Hono, deps: MobileRouteDeps): void {
  const now = deps.now ?? Date.now;

  app.put(MOBILE_CAPABILITIES_PATH, bodyLimit({ maxSize: 2 * 1024, onError: (c) => fail(c, 400, "invalid_request") }), async (c) => {
    if (deps.isClosed()) return fail(c, 503, "unavailable");
    if (!await deps.gate.isEnabled("studio_v2_mobile")) return fail(c, 503, "unavailable");
    let principal;
    try {
      principal = requireRequestPrincipal(c);
    } catch (error: unknown) {
      if (isRequestPrincipalError(error)) {
        const mapped = mapRequestPrincipalError(error, "Mobile registration unavailable");
        if (mapped.log) console.error("[mobile] request principal misconfigured:", error.name);
        return c.json(mapped.body, mapped.status);
      }
      throw error;
    }
    // Collaborators and preview principals are not this computer's owner. A local dev
    // gateway with no configured owner accepts only its dev-default principal.
    const owner = deps.ownerIds.length > 0
      ? deps.ownerIds.includes(principal.userId) && isInteractiveOwnerPrincipal(c, principal)
      : principal.source === "dev-default";
    if (!owner) return fail(c, 404, "invalid_request");
    const parsed = MobileCapabilitiesRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "invalid_request");
    try {
      const saved = await deps.devices.upsert({
        ownerId: principal.userId,
        tokenHash: parsed.data.pushTokenHash,
        capabilities: parsed.data.capabilities,
        deviceSecret: base64UrlToBuffer(parsed.data.deviceSecret),
        appBuild: parsed.data.appBuild,
      });
      if (saved === "unknown_token") return fail(c, 400, "invalid_request");
      return c.json({ ok: true });
    } catch (error: unknown) {
      console.error("[mobile] capability save failed", error instanceof Error ? error.name : typeof error);
      return fail(c, 503, "unavailable");
    }
  });

  // Public path (auth.ts): authenticated here by the action token plus the device proof.
  app.post(MOBILE_ACTIONS_PATH, bodyLimit({ maxSize: 1024, onError: (c) => fail(c, 400, "invalid_request") }), async (c) => {
    if (deps.isClosed()) return fail(c, 503, "unavailable");
    if (!await deps.gate.isEnabled("ws17_push_actions")) return fail(c, 503, "unavailable");
    const parsed = MobileActionRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return fail(c, 400, "invalid_request");
    const request = parsed.data;
    const tokenHash = sha256Hex(request.token);
    if (!deps.perToken.hit(tokenHash)) return fail(c, 429, "rate_limited");
    if (Math.abs(now() - request.issuedAt) > MOBILE_ACTION_CLOCK_SKEW_MS) return fail(c, 401, "unauthorized");
    try {
      const row = await deps.tokens.lookup(tokenHash);
      if (!row) return fail(c, 401, "unauthorized");
      // A token answers only for the registration it was minted for; the capability row outlives that
      // until the hourly sweep. This read refuses early, and the claim checks again in its own statement.
      if (!row.deviceRegistered) {
        await deps.tokens.revokeUnregisteredDevice({ ownerId: row.ownerId, deviceTokenHash: row.deviceTokenHash });
        return fail(c, 401, "unauthorized");
      }
      const device = await deps.devices.get(row.deviceTokenHash);
      if (!device || device.ownerId !== row.ownerId || !device.capabilities.includes("actions_v1")
        || !verifyDeviceProof(device.deviceSecret, request.proof, tokenHash, request.decision, request.clientRequestId, request.issuedAt)) {
        return fail(c, 401, "unauthorized");
      }
      // The owner's minute is charged only to a proven device: a leaked token with a wrong proof
      // is held by the per-token limit above and the platform's per-source limit, not by this one.
      if (!deps.perOwner.hit(row.ownerId)) return fail(c, 429, "rate_limited");
      const port = deps.approvals();
      if (!port) return fail(c, 503, "unavailable");

      const claim = await deps.tokens.claim(tokenHash, request.decision);
      // "unregistered": the device was removed after the read above.
      if (claim.kind === "not_found" || claim.kind === "unregistered") return fail(c, 401, "unauthorized");
      if (claim.kind === "not_allowed") return fail(c, 400, "invalid_request");
      if (claim.kind === "expired") return c.json({ result: "expired" } satisfies MobileActionResult);
      if (claim.kind === "settled") return c.json(claim.result satisfies MobileActionResult);
      // The other button holds the claim and has not applied: retryable, never a guessed winner.
      if (claim.kind === "in_flight") return fail(c, 503, "unavailable");
      // Step 2, outside any transaction. WS-4 replays the same clientRequestId, so a retry after a crash applies once.
      let result: MobileActionResult;
      try {
        const decided = await port.decide({
          approvalId: row.approval.approvalId,
          revision: row.approval.revision,
          decision: request.decision === "approve" ? "allow_once" : "deny",
          actionDigest: row.approval.actionDigest,
          sessionGeneration: row.approval.sessionGeneration,
          clientRequestId: clientRequestIdForToken(tokenHash),
          actor: { kind: "human", via: "mobile_action", device: "phone" },
        });
        const standing = decided.outcome === "deny" ? "deny" as const : "approve" as const;
        result = standing === request.decision ? { result: "applied" } : { result: "already_decided", decision: standing };
      } catch (error: unknown) {
        const stale = staleDecisionOf(error);
        if (!stale.stale) throw error;
        // Another surface answered first: the token is used up and the phone hears what won.
        const won = stale.decision === null ? undefined : stale.decision === "deny" ? "deny" as const : "approve" as const;
        result = stale.expired ? { result: "expired" } : won ? { result: "already_decided", decision: won } : { result: "already_decided" };
      }
      await deps.tokens.consume(tokenHash, result);
      return c.json(result);
    } catch (error: unknown) {
      console.error("[mobile] action failed", error instanceof Error ? error.name : typeof error);
      return fail(c, 503, "unavailable");
    }
  });
}

/**
 * Without the owner database the mobile routes still exist and answer 503
 * `unavailable`: a missing dependency must never look like a missing route.
 */
export function registerUnavailableMobileRoutes(app: Hono): void {
  app.put(MOBILE_CAPABILITIES_PATH, bodyLimit({ maxSize: 2 * 1024, onError: (c) => fail(c, 400, "invalid_request") }), (c) => fail(c, 503, "unavailable"));
  app.post(MOBILE_ACTIONS_PATH, bodyLimit({ maxSize: 1024, onError: (c) => fail(c, 400, "invalid_request") }), (c) => fail(c, 503, "unavailable"));
}
