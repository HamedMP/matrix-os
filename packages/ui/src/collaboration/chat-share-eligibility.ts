import {
  CollaborationGrantSchema,
  CollaborationScopePreflightResponseSchema,
  CollaborationScopeSchema,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import { randomUUID } from "../random-uuid.js";
import type { TeamShareSelection } from "../team/TeamSharePicker.js";

/** PostHog key of `team_chat_shares` (spec 2789 §19), the client half of the standalone Chat share gate. */
export const TEAM_CHAT_SHARES_FLAG = "team-chat-shares";

/** Fixed reasons only: never a server message. */
export type ChatShareUnavailableReason =
  | "disabled"
  | "no_organization"
  | "project_access"
  | "unsupported"
  | "active_work"
  | "unavailable";

export type ChatShareEligibility =
  | { mode: "standalone"; ready: true; preflight: { version: string; confirmationToken: string } }
  | { mode: "standalone"; ready: false; reason: ChatShareUnavailableReason }
  | { mode: "project"; projectId: string }
  | { mode: "unavailable"; reason: ChatShareUnavailableReason };

const MAX_RECIPIENTS = 32;
const GrantsSchema = z.array(CollaborationGrantSchema).max(100);

function runtimeScopes(runtimeId: string): string {
  return `/api/collaboration/runtimes/${encodeURIComponent(runtimeId)}/scopes`;
}

/**
 * Which Share… a Chat gets (spec 2789 §19 100.9, ENG-767). A project Chat is managed through its project's access and
 * never preflights. A standalone Chat asks its owner runtime's preflight and is `ready` only for an eligible answer;
 * the confirmation and revision it returns are what the create must present. The client flag off (or still loading),
 * no selected organization, or an owner runtime without the capability leaves today's snapshot Share in place.
 */
export async function chatShareEligibility({ chat, flagEnabled, organizationId, runtimeId, api }: {
  chat: { id: string; projectId?: string | null };
  flagEnabled: boolean | null;
  organizationId: string | null;
  runtimeId: string | null;
  api: { post(path: string, body: unknown): Promise<unknown> } | null;
}): Promise<ChatShareEligibility> {
  if (flagEnabled !== true) return { mode: "unavailable", reason: "disabled" };
  if (chat.projectId) return { mode: "project", projectId: chat.projectId };
  if (!organizationId || !runtimeId || !api) return { mode: "unavailable", reason: "no_organization" };
  let answer: unknown;
  try {
    answer = await api.post(`${runtimeScopes(runtimeId)}/preflight`, { kind: "chat", resourceId: chat.id, organizationId });
  } catch (error: unknown) {
    console.warn("[chat-team-share] preflight failed", error instanceof Error ? error.name : "UnknownError");
    return { mode: "standalone", ready: false, reason: "unavailable" };
  }
  const parsed = CollaborationScopePreflightResponseSchema.safeParse(answer);
  if (!parsed.success) {
    console.warn("[chat-team-share] preflight answer rejected");
    return { mode: "standalone", ready: false, reason: "unavailable" };
  }
  const { eligible, reason, resourceRevision, confirmationToken } = parsed.data;
  if (eligible && confirmationToken) {
    return { mode: "standalone", ready: true, preflight: { version: resourceRevision, confirmationToken } };
  }
  // The owner knows this Chat belongs to a project the client did not show: no project to open, so no team share.
  if (reason === "project_access") return { mode: "unavailable", reason: "project_access" };
  if (reason === "unsupported") return { mode: "unavailable", reason: "unsupported" };
  return { mode: "standalone", ready: false, reason: reason === "active_work" ? "active_work" : "unavailable" };
}

/**
 * Publishes the picker's choice for a standalone Chat: creates the org-bound Chat scope at the confirmed revision
 * with the preflight's confirmation, then one preset grant per audience (Viewer -> viewer, Editor -> contributor),
 * each at the scope's current revision. An audience that already holds a live grant is skipped, so retrying after
 * a partial failure adds only what did not commit. Any refusal throws; nothing here keeps a server message.
 */
export async function publishStandaloneChatShare({ api, selection, confirmationToken }: {
  api: { get(path: string): Promise<unknown>; post(path: string, body: unknown): Promise<unknown> };
  selection: TeamShareSelection;
  confirmationToken: string;
}): Promise<{ scopeId: string }> {
  const { resource, organizationId, role, audience } = selection;
  if (resource.kind !== "chat") throw new Error("Chat share target mismatch");
  if (audience.kind === "people" && (audience.actorIds.length === 0 || audience.actorIds.length > MAX_RECIPIENTS)) {
    throw new Error("Chat share audience rejected");
  }
  const verified = (value: unknown) => {
    const scope = CollaborationScopeSchema.parse(value);
    if (scope.kind !== "chat" || scope.resourceId !== resource.id || scope.organizationId !== organizationId
      || scope.membershipMode !== "direct" || scope.role !== "owner") throw new Error("Chat scope mismatch");
    return scope;
  };
  const created = verified(await api.post(runtimeScopes(resource.runtimeId), {
    kind: "chat", resourceId: resource.id, organizationId, clientRequestId: randomUUID(),
    expectedRevision: resource.version, confirmationToken,
  }));
  const base = `/api/collaboration/scopes/${encodeURIComponent(created.id)}`;
  const live = GrantsSchema.parse(await api.get(`${base}/grants`))
    .filter((grant) => grant.state === "active" || grant.state === "pending");
  const held = (wanted: { kind: "organization" } | { kind: "member"; actorId: string }) => live.some(({ audience: granted }) =>
    granted.kind === wanted.kind && (granted.kind === "organization" || (wanted.kind === "member" && granted.actorId === wanted.actorId)));
  const audiences = audience.kind === "organization"
    ? [{ kind: "organization" as const }]
    : [...new Set(audience.actorIds)].map((actorId) => ({ kind: "member" as const, actorId }));
  const preset = role === "editor" ? "contributor" : "viewer";
  let revision = created.revision;
  for (const [index, wanted] of audiences.entries()) {
    if (held(wanted)) continue;
    if (index > 0) revision = verified(await api.get(base)).revision;
    CollaborationGrantSchema.parse(await api.post(`${base}/grants`, {
      clientRequestId: randomUUID(), expectedRevision: revision, audience: wanted, preset,
    }));
  }
  return { scopeId: created.id };
}
