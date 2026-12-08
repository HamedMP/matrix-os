/**
 * Organization audit trail (constitution: audit logs for admin operations; spec 2789 §7
 * `organization_audit`). Written in the same transaction as the change it records, so an
 * action and its audit row commit or roll back together. Undo is its own row; nothing erases
 * an earlier one. Detail holds ids and small enums only (≤ 4 KiB), never emails or names.
 */
import type { Kysely } from "kysely";
import type { TeamOrgDatabase } from "./database.js";

export type OrgAuditAction =
  | "team.access_request.approved" | "team.access_request.denied"
  | "team.group.created" | "team.group.renamed" | "team.group.deleted" | "team.group.member_added" | "team.group.member_removed"
  | "team.invite.created" | "team.invite_link.created" | "team.invite.revoked" | "team.invite.restored" | "team.invite.resent"
  | "fleet.payer.requested" | "fleet.payer.approved" | "fleet.payer.denied" | "fleet.payer.changed"
  | "fleet.handover.completed"
  | "team.join.approved" | "team.join.denied" | "team.join.expired"
  | "team.membership_review.kept" | "team.membership_review.removed";

export async function recordOrgAudit(db: Kysely<TeamOrgDatabase>, entry: {
  organizationId: string;
  /** `system`: nobody asked for it (a sweeper deadline); `actorId` then names the platform job. */
  actorKind?: "person" | "system";
  actorId: string;
  action: OrgAuditAction;
  subjectRef: string;
  detail?: Record<string, string | number | boolean>;
}): Promise<void> {
  const detail = JSON.stringify(entry.detail ?? {});
  await db.insertInto("organization_audit").values({
    organization_id: entry.organizationId,
    actor_kind: entry.actorKind ?? "person",
    actor_id: entry.actorId,
    action: entry.action,
    subject_ref: entry.subjectRef,
    detail: detail.length <= 4096 ? detail : "{}",
  }).execute();
}
