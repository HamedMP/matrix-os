import { describe, expect, it, vi } from "vitest";
import { createTeamPendingSharesSource } from "../../packages/ui/src/team/pending-shares.js";

const organizationId = "org_acme";
const actorId = "user_member";
const locator = { scopeId: "10000000-0000-4000-8000-000000000101", runtimeId: "vps-owner-1", ownerId: "user_owner",
  kind: "chat", authorityGeneration: 3 } as const;
const invitationId = "20000000-0000-4000-8000-000000000001";
const grantId = "20000000-0000-4000-8000-000000000002";
const requestId = "20000000-0000-4000-8000-000000000003";
const invitation = { ...locator, status: "invited", organizationId, invitationId };
const named = { id: invitationId, scopeId: locator.scopeId, owner: { actorId: locator.ownerId, displayName: "Riley Hart" },
  target: { actorId, displayName: "Morgan Bell" }, scopeKind: "chat", role: "viewer", status: "pending",
  expiresAt: "2027-01-01T10:00:00.000Z", revision: "4" };
const grant = { ...locator, scopeId: "10000000-0000-4000-8000-000000000102", status: "organization_pending", organizationId, grantId };

function client(items: unknown[] = [invitation], preview: unknown = named) {
  const getDiscovery = vi.fn(async (_path: string) => ({ items, nextCursor: "opaque+cursor" }));
  const request = vi.fn(async (_scope: string, method: string) => method === "GET" ? preview : { scopeId: locator.scopeId });
  const close = vi.fn();
  const source = createTeamPendingSharesSource({ getDiscovery, direct: { request, close } }, { actorId, organizationId });
  return { source, getDiscovery, request, close };
}

describe("Studio Team pending sharing port", () => {
  it("filters the Inbox to the selected org before signed owner previews and exposes only bounded labels", async () => {
    const world = client([invitation, { ...invitation, organizationId: "org_other" }, grant]);
    const page = await world.source.list("current+/2");
    expect(world.getDiscovery).toHaveBeenCalledWith("/api/collaboration/inbox?limit=50&cursor=current%2B%2F2");
    expect(world.request).toHaveBeenCalledTimes(1);
    expect(world.request).toHaveBeenCalledWith(locator.scopeId, "GET", `/api/collaboration/invitations/${invitationId}`,
      undefined, undefined, undefined, { actorId, organizationId, runtimeId: locator.runtimeId });
    expect(page).toEqual({ nextCursor: "opaque+cursor", items: [
      { key: invitationId, locator, preview: { ownerName: "Riley Hart", role: "viewer" }, decision: { kind: "invitation", id: invitationId, revision: "4" } },
      { key: grantId, locator: { ...locator, scopeId: grant.scopeId }, preview: {}, decision: { kind: "grant", id: grantId } },
    ] });
  });

  it("refuses an invitation addressed to another actor before a decision can run", async () => {
    const world = client([invitation], { ...named, target: { actorId: "user_other", displayName: "Other" } });
    expect((await world.source.list()).items).toEqual([]);
    expect(world.request).toHaveBeenCalledTimes(1);
  });

  it("accepts and declines named invites with the bound actor, owner runtime, revision and retry id", async () => {
    const world = client();
    const [item] = (await world.source.list()).items;
    expect(await world.source.accept(item!, requestId)).toEqual({ ok: true });
    expect(await world.source.decline(item!, requestId)).toEqual({ ok: true });
    for (const action of ["accept", "decline"]) {
      expect(world.request).toHaveBeenCalledWith(locator.scopeId, "POST", `/api/collaboration/invitations/${invitationId}/${action}`,
        { expectedRevision: "4", clientRequestId: requestId }, undefined, undefined, { actorId, organizationId, runtimeId: locator.runtimeId });
    }
    expect(world.close).toHaveBeenCalledWith(locator.scopeId);
  });

  it("keeps first-open grant Decline unavailable and uses the existing idempotent Accept endpoint", async () => {
    const world = client([grant]);
    world.request.mockResolvedValue({ state: "active" });
    const [item] = (await world.source.list()).items;
    expect(await world.source.decline(item!, requestId)).toEqual({ ok: false, reason: "unsupported" });
    expect(world.request).not.toHaveBeenCalled();
    expect(await world.source.accept(item!, requestId)).toEqual({ ok: true });
    expect(world.request).toHaveBeenCalledWith(grant.scopeId, "POST", `/api/collaboration/scopes/${grant.scopeId}/grants/${grantId}/accept`,
      {}, undefined, undefined, { actorId, organizationId, runtimeId: locator.runtimeId });
  });
});
