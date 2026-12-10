import {
  CollaborationAcceptInvitationRequestSchema, CollaborationDiscoveryResponseSchema, CollaborationIdSchema, CollaborationInvitationSchema,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { CollaborationDirectApi } from "../collaboration/direct-api.js";
import { CollaborationDirectError, type CollaborationDirectClient } from "../collaboration/direct-client.js";
import { notifyCollaborationDiscoveryChanged } from "../collaboration/discovery-events.js";
import { StudioSharedLocatorSchema, type StudioSharedLocator } from "../studio/shell/shared-open.js";

type PendingShareClient = Pick<CollaborationDirectApi, "getDiscovery"> & {
  direct: Pick<CollaborationDirectClient, "request" | "close">;
};
type Scope = { actorId: string; organizationId: string };

export interface TeamPendingShare {
  key: string;
  locator: StudioSharedLocator;
  /** Named invitations disclose their bounded owner and role only after the owner responds. */
  preview: { ownerName?: string; role?: "viewer" | "editor"; offline?: true };
  decision: { kind: "invitation"; id: string; revision: string } | { kind: "grant"; id: string } | null;
}

export type TeamPendingDecisionResult = { ok: true } | { ok: false; reason: "offline" | "unavailable" | "unsupported" };

const InvitationDecisionReply = z.object({ scopeId: CollaborationIdSchema });
const ActiveGrant = z.object({ state: z.literal("active") });
const PREVIEW_CONCURRENCY = 4;

function offline(error: unknown): boolean {
  return error instanceof CollaborationDirectError && (error.code === "host_offline" || error.code === "unavailable");
}

/** Use one source per authenticated actor and selected organization. Consumers retain a request ID for a retry of the same decision. */
export function createTeamPendingSharesSource(api: PendingShareClient, scope: Scope) {
  const binding = (locator: StudioSharedLocator) => ({ ...scope, runtimeId: locator.runtimeId });
  const decide = async (item: TeamPendingShare, action: "accept" | "decline", clientRequestId: string, signal?: AbortSignal): Promise<TeamPendingDecisionResult> => {
    const locator = StudioSharedLocatorSchema.safeParse(item.locator);
    const decision = item.decision;
    if (!decision || !locator.success || !CollaborationIdSchema.safeParse(decision.id).success) return { ok: false, reason: "unavailable" };
    const { scopeId } = locator.data;
    if (decision.kind === "grant" && action === "decline") return { ok: false, reason: "unsupported" };
    try {
      if (decision.kind === "invitation") {
        const body = CollaborationAcceptInvitationRequestSchema.parse({ expectedRevision: decision.revision, clientRequestId });
        const result = await api.direct.request(scopeId, "POST", `/api/collaboration/invitations/${decision.id}/${action}`,
          body, undefined, signal, binding(locator.data));
        if (InvitationDecisionReply.parse(result).scopeId !== scopeId) return { ok: false, reason: "unavailable" };
      } else {
        const result = await api.direct.request(scopeId, "POST", `/api/collaboration/scopes/${scopeId}/grants/${decision.id}/accept`,
          {}, undefined, signal, binding(locator.data));
        ActiveGrant.parse(result);
      }
      api.direct.close(scopeId);
      notifyCollaborationDiscoveryChanged();
      return { ok: true };
    } catch (error: unknown) {
      if (!signal?.aborted) console.warn("[team] invitation decision failed", error instanceof Error ? error.name : "UnknownError");
      return { ok: false, reason: offline(error) ? "offline" : "unavailable" };
    }
  };

  const list = async (cursor?: string, signal?: AbortSignal): Promise<{ items: TeamPendingShare[]; nextCursor?: string }> => {
    const path = `/api/collaboration/inbox?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = CollaborationDiscoveryResponseSchema.parse(await api.getDiscovery(path));
    const candidates = page.items.filter((item) => item.organizationId === scope.organizationId && item.status !== "accepted");
    const items: TeamPendingShare[] = [];
    for (let index = 0; index < candidates.length; index += PREVIEW_CONCURRENCY) {
      signal?.throwIfAborted();
      const previews = await Promise.all(candidates.slice(index, index + PREVIEW_CONCURRENCY).map(async (item): Promise<TeamPendingShare | null> => {
        const { scopeId, runtimeId, ownerId, kind, authorityGeneration } = item;
        const parsed = StudioSharedLocatorSchema.safeParse({ scopeId, runtimeId, ownerId, kind, authorityGeneration });
        if (!parsed.success || item.status === "accepted") return null;
        const locator = parsed.data;
        if (item.status === "organization_pending") {
          return { key: item.grantId, locator, preview: {}, decision: { kind: "grant", id: item.grantId } };
        }
        try {
          const value = await api.direct.request(scopeId, "GET", `/api/collaboration/invitations/${item.invitationId}`,
            undefined, undefined, signal, binding(locator));
          const preview = CollaborationInvitationSchema.parse(value);
          if (preview.id !== item.invitationId || preview.scopeId !== scopeId || preview.scopeKind !== kind
            || preview.owner.actorId !== ownerId || preview.target.actorId !== scope.actorId || preview.status !== "pending") return null;
          return { key: preview.id, locator, preview: { ownerName: preview.owner.displayName, role: preview.role },
            decision: { kind: "invitation", id: preview.id, revision: preview.revision } };
        } catch (error: unknown) {
          if (offline(error)) return { key: item.invitationId, locator, preview: { offline: true }, decision: null };
          if (!signal?.aborted) console.warn("[team] invitation preview unavailable", error instanceof Error ? error.name : "UnknownError");
          return null;
        }
      }));
      items.push(...previews.filter((item) => item !== null));
    }
    signal?.throwIfAborted();
    return { items, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) };
  };

  return {
    list,
    accept: (item: TeamPendingShare, requestId: string, signal?: AbortSignal) => decide(item, "accept", requestId, signal),
    decline: (item: TeamPendingShare, requestId: string, signal?: AbortSignal) => decide(item, "decline", requestId, signal),
  };
}
