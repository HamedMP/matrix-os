/**
 * Invite list and dialog derivations (spec 2789 R-11..R-13, frames L8.1 and
 * L8.2). One pure model feeds Web Desktop, Web Canvas and Electron Desktop.
 *
 * Optimistic rules (quality bar §8): a send shows Pending rows at once; a 409
 * keeps the user's rows with "Changed elsewhere · Review"; a revoke applies at
 * once with a 5 s Undo; nothing reverts silently.
 */
import {
  TEAM_INVITE_BATCH_MAX,
  type OrganizationGroup,
  type OrganizationInvite,
  type OrganizationManagementRole,
  type TeamInviteStatus,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

export const INVITE_UNDO_MS = 5_000;
const EmailSchema = z.email().max(320);

export type InviteRowFlag = "sending" | "changed_elsewhere" | "failed";

export interface InviteListEntry {
  invite: OrganizationInvite;
  /** Client-only state for optimistic rows. */
  flag?: InviteRowFlag;
  /** Set while a revoke can still be undone (epoch ms deadline). */
  undoUntil?: number;
  /** The link URL, only in the session that created it (the server never returns it again). */
  copyUrl?: string;
}

export type InviteAction = "resend" | "revoke" | "copy" | "undo" | "review";

export interface InviteRowView {
  id: string;
  marker: string;
  title: string;
  subtitle: string;
  badge: { label: string; tone: "warning" | "danger" | "success" | "neutral" } | null;
  actions: InviteAction[];
  note: string | null;
}

const STATUS_BADGE: Record<TeamInviteStatus, InviteRowView["badge"]> = {
  pending: { label: "Pending", tone: "warning" },
  not_sent: { label: "Not sent", tone: "danger" },
  waiting_for_approval: { label: "Waiting for approval", tone: "warning" },
  joined: { label: "Joined", tone: "success" },
  expired: { label: "Expired", tone: "danger" },
  revoked: { label: "Revoked", tone: "neutral" },
  exhausted: { label: "Used up", tone: "neutral" },
};

export function relativeAge(iso: string, now: number): string {
  const elapsed = Math.max(0, now - Date.parse(iso));
  const minutes = Math.floor(elapsed / 60_000);
  if (Number.isNaN(minutes) || minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function expiresIn(iso: string, now: number): string {
  const remaining = Date.parse(iso) - now;
  if (Number.isNaN(remaining) || remaining <= 0) return "expired";
  const days = Math.ceil(remaining / 86_400_000);
  return days <= 1 ? "expires today" : `expires in ${days} days`;
}

function roleName(role: OrganizationManagementRole): string {
  return role === "org:admin" ? "Admin" : "Member";
}

function groupNames(groupIds: readonly string[], groups: readonly OrganizationGroup[]): string[] {
  const byId = new Map(groups.map((group) => [group.groupId, group.name]));
  return groupIds.map((groupId) => byId.get(groupId)).filter((name): name is string => Boolean(name));
}

export function describeInvite(entry: InviteListEntry, groups: readonly OrganizationGroup[], now: number): InviteRowView {
  const { invite } = entry;
  const parts = [roleName(invite.role), ...groupNames(invite.groupIds, groups)];
  const undoable = entry.undoUntil !== undefined && entry.undoUntil > now;
  const note = entry.flag === "changed_elsewhere" ? "Changed elsewhere · Review"
    : entry.flag === "failed" ? "Couldn't save · Retry"
      : entry.flag === "sending" ? "Sending…" : null;
  if (invite.kind === "link") {
    const usage = [`${invite.uses} joined`, ...(invite.waitingForApproval > 0 ? [`${invite.waitingForApproval} waiting for approval`] : []), expiresIn(invite.expiresAt, now)];
    const active = invite.status === "pending";
    return {
      id: invite.inviteId,
      marker: "#",
      title: invite.label,
      subtitle: [...parts, ...usage].join(" · "),
      badge: active ? { label: "Active", tone: "success" } : STATUS_BADGE[invite.status],
      actions: undoable ? ["undo"] : active ? [...(entry.copyUrl ? ["copy" as const] : []), "revoke"] : [],
      note,
    };
  }
  const resendable = invite.status === "pending" || invite.status === "expired" || invite.status === "not_sent";
  const actions: InviteAction[] = undoable ? ["undo"]
    : entry.flag === "changed_elsewhere" ? ["review"]
      : entry.flag === "sending" ? []
        : [...(resendable ? ["resend" as const] : []), ...(invite.status === "pending" || invite.status === "not_sent" ? ["revoke" as const] : [])];
  return {
    id: invite.inviteId,
    marker: invite.emailAddress.slice(0, 1).toUpperCase(),
    title: invite.emailAddress,
    subtitle: [...parts, `sent ${relativeAge(invite.createdAt, now)}`].join(" · "),
    badge: STATUS_BADGE[invite.status],
    actions,
    note,
  };
}

/** Splits pasted text on commas, semicolons and whitespace; keeps order, drops duplicates. */
export function parseEmailInput(text: string): { valid: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const value = raw.trim();
    if (!value) continue;
    const lower = value.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    if (EmailSchema.safeParse(lower).success) valid.push(lower);
    else invalid.push(value);
  }
  return { valid, invalid };
}

export interface InviteDraft {
  emails: string[];
  role: OrganizationManagementRole;
  groupIds: string[];
  kind?: "email" | "fde";
}

export type InviteDraftError = "no_emails" | "too_many" | "invalid";

/** The Send button label and whether it can submit ("Send 2 invites"). */
export function draftSummary(draft: InviteDraft, pendingText: string): { label: string; error: InviteDraftError | null } {
  const pending = parseEmailInput(pendingText);
  const emails = [...new Set([...draft.emails, ...pending.valid])];
  if (pending.invalid.length > 0) return { label: "Send invites", error: "invalid" };
  if (emails.length === 0) return { label: "Send invites", error: "no_emails" };
  if (emails.length > TEAM_INVITE_BATCH_MAX) return { label: `Send ${emails.length} invites`, error: "too_many" };
  return { label: `Send ${emails.length} invite${emails.length === 1 ? "" : "s"}`, error: null };
}

/** Optimistic rows for a batch while it sends (temporary ids, never sent to the server). */
export function optimisticInvites(draft: InviteDraft, now: number, tempId: (index: number) => string): InviteListEntry[] {
  return draft.emails.map((email, index) => ({
    flag: "sending",
    invite: {
      kind: draft.kind === "fde" ? "fde" : "email",
      inviteId: tempId(index),
      emailAddress: email,
      role: draft.role,
      groupIds: draft.groupIds,
      status: "pending",
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 30 * 86_400_000).toISOString(),
      revision: 1,
    },
  }));
}

export const INVITE_DRAFT_ERROR_COPY: Record<InviteDraftError, string> = {
  no_emails: "Add at least one email",
  too_many: `Up to ${TEAM_INVITE_BATCH_MAX} emails at a time`,
  invalid: "Check the highlighted email",
};
