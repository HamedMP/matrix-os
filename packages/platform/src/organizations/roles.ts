/**
 * Clerk organization vocabulary for V1 (S03 / T016).
 *
 * V1 uses Clerk's default roles. Unknown roles are stored verbatim (bounded)
 * and grant nothing. Application permissions are derived from the role here,
 * never stored: `org:admin` alone grants `org:mcp_admin` (spec 2691). `collaboration.aiSubmission` is projected from organization
 * public metadata; anything other than the literal "members" is owner-only.
 */
import { z } from "zod/v4";
import type { OrganizationAiSubmission } from "./database.js";

export const CLERK_DEFAULT_ROLES = Object.freeze(["org:admin", "org:member"] as const);
export type OrganizationApplicationPermission = "org:mcp_admin";
const ROLE_PERMISSIONS: Readonly<Record<string, readonly OrganizationApplicationPermission[]>> = Object.freeze({
  "org:admin": Object.freeze(["org:mcp_admin"] as const),
});

export function hasOrganizationPermission(role: string, permission: OrganizationApplicationPermission): boolean {
  return Object.hasOwn(ROLE_PERMISSIONS, role) && ROLE_PERMISSIONS[role]!.includes(permission);
}

const ROLE_PATTERN = /^[A-Za-z0-9:_.-]{1,64}$/;
const ORGANIZATION_ID_PATTERN = /^org_[A-Za-z0-9]{1,124}$/;
const ACTOR_ID_PATTERN = /^user_[A-Za-z0-9_-]{1,123}$/;
const MEMBERSHIP_ID_PATTERN = /^[A-Za-z0-9_:-]{1,128}$/;

export const ClerkOrganizationIdSchema = z.string().regex(ORGANIZATION_ID_PATTERN);
export const ClerkActorIdSchema = z.string().regex(ACTOR_ID_PATTERN);
export const ClerkRoleSchema = z.string().regex(ROLE_PATTERN);

export interface OrganizationSnapshot {
  organizationId: string;
  name: string;
  slug: string;
  aiSubmission: OrganizationAiSubmission;
  sourceUpdatedAt: Date;
  lifecycle?: "active" | "deleted";
}

export interface MembershipSnapshot {
  membershipId: string;
  createdAt?: Date;
  actorId: string;
  role: string;
  sourceUpdatedAt: Date;
  /** Display-only: who the member is, so Share can show people instead of ids. Never authority. */
  profile?: MemberProfile;
}

/**
 * The profile fields an event reported (an absent field leaves the stored value alone), and when
 * the source observed them, so an older report never replaces a newer one.
 */
export interface MemberProfile {
  displayName?: string | null;
  email?: string | null;
  imageUrl?: string | null;
  observedAt: Date;
}

const MAX_DISPLAY_NAME = 120;
const MAX_EMAIL = 254;
const MAX_IMAGE_URL = 2_048;
const MemberEmailSchema = z.email().max(MAX_EMAIL);
const CONTROL_CHARACTERS = /\p{Cc}/gu;

function label(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CONTROL_CHARACTERS, " ").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

/**
 * Clerk's `public_user_data` as a bounded display profile: first and last name, the identifier
 * only when it is an email address (it may be a phone number or username), and an https image.
 * Anything else is dropped rather than rejected, so a profile never blocks a membership change.
 * Only the fields the payload carries are reported; none at all means no profile.
 */
export function projectMemberProfile(data: Readonly<Record<string, unknown>>, observedAt: Date): MemberProfile | undefined {
  const profile: MemberProfile = { observedAt };
  // A single name field is not enough to safely rebuild the combined name. Both keys may still
  // carry null, which is an explicit report that one side is absent.
  if ("first_name" in data && "last_name" in data) {
    profile.displayName = label([label(data.first_name, MAX_DISPLAY_NAME), label(data.last_name, MAX_DISPLAY_NAME)]
      .filter((part): part is string => part !== null).join(" "), MAX_DISPLAY_NAME);
  }
  if ("identifier" in data) {
    const identifier = label(data.identifier, MAX_EMAIL + 1);
    const email = MemberEmailSchema.safeParse(identifier);
    profile.email = email.success ? email.data : null;
  }
  if ("image_url" in data || "profile_image_url" in data) {
    profile.imageUrl = httpsImage(data.image_url) ?? httpsImage(data.profile_image_url);
  }
  return Object.keys(profile).length > 1 ? profile : undefined;
}

function httpsImage(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_IMAGE_URL) return null;
  try {
    const url = new URL(value);
    // Normalization can lengthen the address (percent-encoding); the stored value is what is bounded.
    return url.protocol === "https:" && !url.username && !url.password && url.href.length <= MAX_IMAGE_URL ? url.href : null;
  } catch (error: unknown) {
    if (!(error instanceof TypeError)) console.warn("[organizations] profile image rejected", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

export type ClerkOrganizationEventType =
  | "organization.created"
  | "organization.updated"
  | "organization.deleted"
  | "organizationMembership.created"
  | "organizationMembership.updated"
  | "organizationMembership.deleted";

export interface ClerkOrganizationSourceEvent {
  eventId: string;
  type: ClerkOrganizationEventType;
  occurredAt: Date;
  organization: OrganizationSnapshot;
  membership?: MembershipSnapshot;
}

export function normalizeClerkRole(role: unknown): string {
  const parsed = ClerkRoleSchema.safeParse(role);
  return parsed.success ? parsed.data : "org:member";
}

export function projectAiSubmission(publicMetadata: unknown): OrganizationAiSubmission {
  if (!publicMetadata || typeof publicMetadata !== "object") return "owner_only";
  const collaboration = (publicMetadata as { collaboration?: unknown }).collaboration;
  if (!collaboration || typeof collaboration !== "object") return "owner_only";
  return (collaboration as { aiSubmission?: unknown }).aiSubmission === "members" ? "members" : "owner_only";
}

const ClerkTimestampSchema = z.number().int().nonnegative().max(8.64e15);
const SafeLabelSchema = z.string().trim().min(1).max(200);

const ClerkOrganizationDataSchema = z.object({
  id: ClerkOrganizationIdSchema,
  name: SafeLabelSchema.optional(),
  slug: SafeLabelSchema.optional(),
  public_metadata: z.unknown().optional(),
  created_at: ClerkTimestampSchema.optional(),
  updated_at: ClerkTimestampSchema.optional(),
  deleted: z.boolean().optional(),
}).passthrough();

const ClerkMembershipDataSchema = z.object({
  id: z.string().regex(MEMBERSHIP_ID_PATTERN),
  role: z.unknown().optional(),
  created_at: ClerkTimestampSchema.optional(),
  updated_at: ClerkTimestampSchema.optional(),
  organization: ClerkOrganizationDataSchema,
  public_user_data: z.object({ user_id: ClerkActorIdSchema }).passthrough(),
}).passthrough();

const ClerkWebhookEnvelopeSchema = z.object({
  type: z.string().max(80),
  data: z.unknown(),
  timestamp: ClerkTimestampSchema.optional(),
}).passthrough();

const InvitationDataSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/),
  organization_id: ClerkOrganizationIdSchema,
  email_address: z.email().max(320),
  role: ClerkRoleSchema,
  status: z.enum(["pending", "accepted", "revoked", "expired"]).optional(),
  user_id: ClerkActorIdSchema.optional(),
  created_at: ClerkTimestampSchema,
  updated_at: ClerkTimestampSchema.optional(),
  expires_at: ClerkTimestampSchema,
  private_metadata: z.object({ matrixInviteId: z.uuid().optional() }).optional().nullable(),
});

export interface ClerkInvitationSnapshot {
  invitationId: string;
  organizationId: string;
  emailAddress: string;
  role: string;
  status: "pending" | "accepted" | "revoked" | "expired";
  actorId?: string;
  matrixInviteId?: string;
  createdAt: Date;
  sourceUpdatedAt: Date;
  expiresAt: Date;
}

export type ParsedClerkWebhook =
  | { kind: "invitation"; invitation: ClerkInvitationSnapshot }
  | { kind: "organization"; event: ClerkOrganizationSourceEvent }
  | { kind: "ignored"; type: string }
  | { kind: "invalid" };

function organizationFromData(data: z.infer<typeof ClerkOrganizationDataSchema>, occurredAt: Date, deleted = false): OrganizationSnapshot {
  const sourceUpdatedAt = data.updated_at !== undefined ? new Date(data.updated_at) : occurredAt;
  return {
    organizationId: data.id,
    name: data.name ?? data.slug ?? data.id,
    slug: data.slug ?? data.id,
    aiSubmission: projectAiSubmission(data.public_metadata),
    sourceUpdatedAt,
    lifecycle: deleted || data.deleted ? "deleted" : "active",
  };
}

/**
 * Maps one verified Clerk webhook body to a normalized source event. Unknown
 * event types are ignored (acknowledged, never applied); malformed payloads
 * for known types are invalid and rejected.
 */
export function parseClerkOrganizationWebhook(eventId: string, body: unknown): ParsedClerkWebhook {
  const envelope = ClerkWebhookEnvelopeSchema.safeParse(body);
  if (!envelope.success) return { kind: "invalid" };
  const type = envelope.data.type;
  const occurredAt = envelope.data.timestamp !== undefined ? new Date(envelope.data.timestamp) : new Date();
  if (type === "organizationInvitation.created" || type === "organizationInvitation.updated"
    || type === "organizationInvitation.accepted" || type === "organizationInvitation.revoked") {
    const parsed = InvitationDataSchema.safeParse(envelope.data.data);
    if (!parsed.success) return { kind: "invalid" };
    const data = parsed.data;
    const status = type === "organizationInvitation.revoked" ? "revoked" : type === "organizationInvitation.accepted"
      ? "accepted" : data.status ?? "pending";
    const eventTimestamp = envelope.data.timestamp;
    const updatedAt = data.updated_at ?? eventTimestamp ?? data.created_at;
    const timestamp = status === "revoked" || status === "accepted"
      ? Math.max(updatedAt, eventTimestamp ?? 0) : updatedAt;
    return { kind: "invitation", invitation: {
      invitationId: data.id, organizationId: data.organization_id, emailAddress: data.email_address.toLowerCase(),
      role: data.role, status, actorId: data.user_id, matrixInviteId: data.private_metadata?.matrixInviteId,
      createdAt: new Date(data.created_at), sourceUpdatedAt: new Date(timestamp), expiresAt: new Date(data.expires_at),
    } };
  }
  if (type === "organization.created" || type === "organization.updated" || type === "organization.deleted") {
    const data = ClerkOrganizationDataSchema.safeParse(envelope.data.data);
    if (!data.success) return { kind: "invalid" };
    return {
      kind: "organization",
      event: { eventId, type, occurredAt, organization: organizationFromData(data.data, occurredAt, type === "organization.deleted") },
    };
  }
  if (type === "organizationMembership.created" || type === "organizationMembership.updated" || type === "organizationMembership.deleted") {
    const data = ClerkMembershipDataSchema.safeParse(envelope.data.data);
    if (!data.success) return { kind: "invalid" };
    const sourceUpdatedAt = type === "organizationMembership.deleted" && envelope.data.timestamp !== undefined
      ? occurredAt : new Date(data.data.updated_at ?? data.data.created_at ?? occurredAt.getTime());
    const profileObservedAt = envelope.data.timestamp !== undefined
      ? occurredAt
      : data.data.updated_at !== undefined ? new Date(data.data.updated_at) : undefined;
    return {
      kind: "organization",
      event: {
        eventId,
        type,
        occurredAt,
        organization: organizationFromData(data.data.organization, occurredAt),
        membership: {
          membershipId: data.data.id,
          ...(data.data.created_at !== undefined ? { createdAt: new Date(data.data.created_at) } : {}),
          actorId: data.data.public_user_data.user_id,
          role: normalizeClerkRole(data.data.role),
          sourceUpdatedAt,
          ...(profileObservedAt ? { profile: projectMemberProfile(data.data.public_user_data, profileObservedAt) } : {}),
        },
      },
    };
  }
  return { kind: "ignored", type };
}
