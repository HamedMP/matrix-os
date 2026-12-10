/**
 * Spec 2789 §19 (ENG-767): `POST /api/collaboration/scopes/:scopeId/stop`, the owner's Stop sharing
 * for a standalone Chat. It reads no new-share switch: stopping an existing share stays available
 * with every admission switch off. The body is bounded by the composition's mutation `bodyLimit`.
 *
 * Authentication is the create route's owner-runtime identity (an owner-runtime session, or the
 * runtime-bound relay proof), bound to the scope's runtime and organization plus current organization
 * membership. It is not bound to the scope's authority generation, so a lost response can be
 * recovered with a fresh session after the stop ended every old scope session.
 */
import { CollaborationIdSchema, CollaborationScopeStopReceiptSchema, CollaborationScopeStopRequestSchema } from "@matrix-os/contracts";
import type { Context, Hono } from "hono";
import { CollaborationAuthorizationError } from "./authority.js";
import { readDirectCredentials } from "./direct-routes.js";
import {
  digest,
  handle,
  notifyScope,
  ownerRuntimeIdentity,
  readJson,
  requireOrganizationMembership,
  requireOwnerCreationProof,
  verifyHttp,
  type CollaborationRouteOptions,
} from "./route-support.js";

export function registerChatScopeStopRoutes(routes: Hono, options: CollaborationRouteOptions): void {
  routes.post("/api/collaboration/scopes/:scopeId/stop", async (c) => handle(c, async () => {
    const scopeId = CollaborationIdSchema.parse(c.req.param("scopeId"));
    const { value, bytes } = await readJson(c);
    const actorId = await authorizeStopOwner(options, c, bytes, scopeId);
    const input = CollaborationScopeStopRequestSchema.parse(value);
    const result = await options.repository.stopChatSharing({
      scopeId,
      actorId,
      clientRequestId: input.clientRequestId,
      expectedRevision: Number(input.expectedRevision),
      payloadHash: digest(bytes),
    });
    // After commit: close each former collaborator's streams, then reauthorize what is left on the scope,
    // which drops every connection of the old authority generation.
    for (const revokedActorId of result.revokedActorIds) {
      try {
        options.onRevoked?.(scopeId, revokedActorId);
      } catch (error: unknown) {
        console.warn("[collaboration-stop] revocation notice failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
    await notifyScope(options, scopeId);
    if (result.drainPending) await drainBriefly(options, { scopeId, actorId, clientRequestId: input.clientRequestId });
    return c.json(CollaborationScopeStopReceiptSchema.parse(result.receipt));
  }));
}

const STOP_DRAIN_WAIT_MS = 5_000;

/**
 * One bounded drain attempt after commit, with no database lock held. The receipt reports the committed
 * stop either way; whatever is left is resumed by the drain sweep, including after a restart.
 */
async function drainBriefly(
  options: CollaborationRouteOptions,
  key: { scopeId: string; actorId: string; clientRequestId: string },
): Promise<void> {
  if (!options.chatScopeStopDrain) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      options.chatScopeStopDrain.drain(key),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, STOP_DRAIN_WAIT_MS); timer.unref?.(); }),
    ]);
  } catch (error: unknown) {
    console.warn("[collaboration-stop] drain deferred to the sweep", error instanceof Error ? error.name : "UnknownError");
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The create route's owner-runtime identity, bound to this scope's runtime and organization, plus
 * fresh organization membership. A signed collaborator gets 403; an actor with no access to the
 * scope, another owner, an unknown scope or another organization get the same generic 404.
 */
async function authorizeStopOwner(
  options: CollaborationRouteOptions,
  c: Context,
  bytes: Uint8Array,
  scopeId: string,
): Promise<string> {
  let actorId: string;
  let sessionOrganizationId: string | undefined;
  if (readDirectCredentials(c)) {
    const identity = await ownerRuntimeIdentity(options, c, bytes, options.runtimeId);
    actorId = identity.actorId;
    sessionOrganizationId = identity.organizationId;
  } else {
    const proof = await verifyHttp(options.verifier, c, bytes);
    if (proof.actorId !== proof.ownerId) await refuseNonOwner(options, scopeId, proof.actorId);
    requireOwnerCreationProof(proof, proof.runtimeId, options.runtimeId);
    actorId = proof.actorId;
  }
  const scope = await options.repository.getScope(scopeId);
  if (!scope || scope.ownerId !== actorId || !scope.organizationId || scope.authorityRuntimeId !== options.runtimeId
    || (sessionOrganizationId !== undefined && sessionOrganizationId !== scope.organizationId)) {
    throw new CollaborationAuthorizationError("not_found", "Scope not found");
  }
  await requireOrganizationMembership(options, actorId, scope.organizationId);
  return actorId;
}

async function refuseNonOwner(options: CollaborationRouteOptions, scopeId: string, actorId: string): Promise<never> {
  try {
    await options.authority.authorize({ scopeId, actorId, action: "read" });
  } catch (error: unknown) {
    if (error instanceof CollaborationAuthorizationError && error.code !== "unavailable") {
      throw new CollaborationAuthorizationError("not_found", "Scope not found");
    }
    throw error;
  }
  throw new CollaborationAuthorizationError("forbidden", "Owner scope access is required");
}
