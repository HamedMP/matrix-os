/**
 * Spec 2789 §19 (ENG-767) frozen Stop sharing wire: the request, the receipt, the 409 codes, and the
 * scope-wide directory revocation. Fault detected: a scope-wide revocation that could also publish an
 * audience, an invitation or a project route, so a stopped share could reappear in someone's Team list.
 */
import {
  CollaborationDirectoryEventSchema,
  CollaborationScopeStopConflictSchema,
  CollaborationScopeStopReceiptSchema,
  CollaborationScopeStopRequestSchema,
} from "@matrix-os/contracts";
import { describe, expect, it } from "vitest";

const scopeId = "10000000-0000-4000-8000-000000000001";
const event = {
  eventId: "40000000-0000-4000-8000-000000000001", scopeId, runtimeId: "runtime_owner", ownerId: "user_owner",
  kind: "chat" as const, organizationId: "org_matrix_team", authorityGeneration: 2, metadataRevision: 2,
  scopeRevoked: true as const, recipients: [{ actorId: "user_owner", status: "revoked" as const }],
};

describe("Stop sharing wire", () => {
  it("accepts the frozen request and receipt and names already_stopped", () => {
    expect(CollaborationScopeStopRequestSchema.parse({ clientRequestId: scopeId, expectedRevision: "3" }))
      .toEqual({ clientRequestId: scopeId, expectedRevision: "3" });
    expect(CollaborationScopeStopRequestSchema.safeParse({ clientRequestId: scopeId, expectedRevision: 3 }).success).toBe(false);
    expect(CollaborationScopeStopReceiptSchema.safeParse({
      scope: { id: scopeId, lifecycle: "private", revision: "2", authorityGeneration: "2" },
      stoppedAt: "2026-12-10T12:00:00.000Z", revokedGrants: 1, revokedInvitations: 0, cancelledQueuedTurns: 0,
    }).success).toBe(true);
    expect(CollaborationScopeStopConflictSchema.options).toEqual(["already_stopped", "stale_revision", "project_access"]);
  });

  it("keeps a scope-wide revocation to revoked recipients with no audience, pointer or route", () => {
    expect(CollaborationDirectoryEventSchema.parse(event)).toEqual(event);
    expect(CollaborationDirectoryEventSchema.parse({ ...event, recipients: [] }).recipients).toEqual([]);
    for (const invalid of [
      { ...event, recipients: [{ actorId: "user_editor", status: "accepted" }] },
      { ...event, audience: "organization", organizationGrantId: scopeId },
      { ...event, parentScopeId: "10000000-0000-4000-8000-000000000002", recipients: [] },
      { ...event, scopeRevoked: false },
    ]) {
      expect(CollaborationDirectoryEventSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
