/**
 * Spec 2789 §19 (ENG-767): `POST /api/collaboration/scopes/:scopeId/stop`, the owner's Stop sharing
 * for a standalone Chat. It reads no new-share switch: stopping an existing share stays available
 * with every admission switch off. The body is bounded by the composition's mutation `bodyLimit`.
 */
import { CollaborationIdSchema, CollaborationScopeStopReceiptSchema, CollaborationScopeStopRequestSchema } from "@matrix-os/contracts";
import type { Context, Hono } from "hono";
import { CollaborationAuthorizationError } from "./authority.js";
import {
  authorizeOwnerScope,
  digest,
  handle,
  notifyScope,
  readJson,
  verifyHttp,
  type CollaborationRouteOptions,
} from "./route-support.js";

const OWNER_RUNTIME_HEADER = "x-matrix-collaboration-owner-runtime";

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
    return c.json(CollaborationScopeStopReceiptSchema.parse(result.receipt));
  }));
}

/**
 * The owner proof path of the other owner scope mutations. A signed collaborator gets 403; an actor
 * with no access to the scope gets the same generic 404 as an unknown scope.
 */
async function authorizeStopOwner(
  options: CollaborationRouteOptions,
  c: Context,
  bytes: Uint8Array,
  scopeId: string,
): Promise<string> {
  if (c.req.header(OWNER_RUNTIME_HEADER) === "1" || options.directSessions) {
    return (await authorizeOwnerScope(options, c, bytes, scopeId)).actorId;
  }
  const proof = await verifyHttp(options.verifier, c, bytes);
  if (proof.scopeId !== scopeId) throw new CollaborationAuthorizationError("not_found", "Scope not found");
  if (proof.actorId === proof.ownerId) return proof.actorId;
  try {
    await options.authority.authorize({ scopeId, actorId: proof.actorId, action: "read" });
  } catch (error: unknown) {
    if (error instanceof CollaborationAuthorizationError && error.code !== "unavailable") {
      throw new CollaborationAuthorizationError("not_found", "Scope not found");
    }
    throw error;
  }
  throw new CollaborationAuthorizationError("forbidden", "Owner scope access is required");
}
