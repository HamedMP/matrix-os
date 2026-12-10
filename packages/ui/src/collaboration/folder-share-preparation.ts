import { CollaborationScopePreflightResponseSchema, OrganizationManagementMembersPageSchema } from "@matrix-os/contracts";

const MAX_MEMBERS = 500;
const MAX_PAGES = 5;

export interface FolderShareMember {
  actorId: string;
  displayName: string;
}

/**
 * The verified members of the selected organization for the 100.1 Share picker (WS-11's TeamSharePicker takes them
 * caller-scoped): platform `GET /api/organizations/:orgId/members` pages, each parsed strictly, at most 500, without
 * the owner (the authenticated actor bound to the owner API) and without duplicates. Throws on any malformed page,
 * and before any request when the owner is unknown, so the owner can never be offered as a recipient.
 */
export async function loadFolderShareMembers({ api, organizationId, ownerActorId }: {
  api: { get(path: string): Promise<unknown> };
  organizationId: string;
  ownerActorId: string | null;
}): Promise<FolderShareMember[]> {
  if (!ownerActorId) throw new Error("Share owner unknown");
  const base = `/api/organizations/${encodeURIComponent(organizationId)}/members`;
  const byActor = new Map<string, FolderShareMember>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES && byActor.size < MAX_MEMBERS; page += 1) {
    const parsed = OrganizationManagementMembersPageSchema.parse(await api.get(cursor ? `${base}?cursor=${encodeURIComponent(cursor)}` : base));
    for (const member of parsed.members) {
      if (member.actorId === ownerActorId || byActor.has(member.actorId) || byActor.size >= MAX_MEMBERS) continue;
      byActor.set(member.actorId, { actorId: member.actorId, displayName: member.displayName });
    }
    cursor = parsed.nextCursor;
    if (!cursor) break;
  }
  return [...byActor.values()];
}

export type FolderShareVersion = { ok: true; version: string } | { ok: false; reason: "organization_mismatch" | "unavailable" };

/**
 * The picker's resource version (WS-11): the registered folder project's successful preflight `resourceRevision` on
 * the owner runtime. A read: it signs a short-lived token and prepares no scope. Never throws for an answer; a
 * transport failure rejects.
 */
export async function readFolderShareVersion({ api, runtimeId, projectId, organizationId }: {
  api: { post(path: string, body: unknown): Promise<unknown> };
  runtimeId: string;
  projectId: string;
  organizationId: string;
}): Promise<FolderShareVersion> {
  const answer = CollaborationScopePreflightResponseSchema.safeParse(await api.post(
    `/api/collaboration/runtimes/${encodeURIComponent(runtimeId)}/scopes/preflight`,
    { kind: "project", resourceId: projectId, organizationId },
  ));
  if (!answer.success) return { ok: false, reason: "unavailable" };
  if (answer.data.eligible) return { ok: true, version: answer.data.resourceRevision };
  return { ok: false, reason: answer.data.reason === "organization_mismatch" ? "organization_mismatch" : "unavailable" };
}
