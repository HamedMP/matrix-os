/**
 * The `linear.event` payload the platform's Linear agent forwards
 * (`packages/platform/src/factory/linear/webhook.ts` builds it). The
 * coordinator validates it again here: the platform is trusted to verify
 * Linear's signature, not to shape untrusted text.
 */
import { z } from "zod/v4";
import { LinearIdentifierSchema } from "@matrix-os/contracts/factory";

export const LINEAR_EVENT_KINDS = ["session.created", "session.prompted", "session.stop", "comment.created"] as const;
export type LinearEventKind = (typeof LINEAR_EVENT_KINDS)[number];

const LinearId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

export const LinearIssueSchema = z.strictObject({
  id: LinearId,
  identifier: LinearIdentifierSchema,
  title: z.string().min(1).max(240),
  url: z.string().max(500).regex(/^https:\/\/linear\.app\//).nullable(),
  description: z.string().max(16 * 1024),
});
export type LinearIssue = z.infer<typeof LinearIssueSchema>;

export const LinearAuthorSchema = z.strictObject({
  linearUserId: LinearId,
  name: z.string().min(1).max(120),
  email: z.email().max(320).nullable(),
});
export type LinearAuthor = z.infer<typeof LinearAuthorSchema>;

export const LinearEventPayloadSchema = z.strictObject({
  sessionId: LinearId.nullable(),
  commentId: LinearId.nullable(),
  activityId: LinearId.nullable(),
  issue: LinearIssueSchema,
  author: LinearAuthorSchema.nullable(),
  /**
   * The Matrix user the platform resolved for the author (the owner, or a
   * current member of the owner's organizations by email), or null.
   * Membership on the factory's project is still decided here.
   */
  actorId: z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/).nullable().default(null),
  body: z.string().max(8 * 1024),
});
export type LinearEventPayload = z.infer<typeof LinearEventPayloadSchema>;

export interface ParsedLinearEvent {
  eventId: string;
  kind: LinearEventKind;
  organizationId: string;
  payload: LinearEventPayload;
}

export function parseLinearEventPayload(input: { eventId: string; kind: string; organizationId: string; payload: unknown }): ParsedLinearEvent | null {
  if (!(LINEAR_EVENT_KINDS as readonly string[]).includes(input.kind)) return null;
  const payload = LinearEventPayloadSchema.safeParse(input.payload);
  if (!payload.success) return null;
  const kind = input.kind as LinearEventKind;
  if (kind !== "comment.created" && !payload.data.sessionId) return null;
  if (kind === "comment.created" && !payload.data.commentId) return null;
  if (kind === "session.prompted" && !payload.data.activityId) return null;
  return { eventId: input.eventId, kind, organizationId: input.organizationId, payload: payload.data };
}
