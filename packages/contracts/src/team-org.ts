/**
 * Team and organization contracts for Studio v2 WS-11 (spec 2789, ENG-767).
 *
 * The roster is a read of the platform membership projection: a member only
 * appears while their membership is positively verified. Every page carries
 * `observedAt` so clients can mark data older than two minutes as stale.
 */
import { z } from "zod/v4";
import { CollaborationOrganizationIdSchema } from "#collaboration-identity";
import { OrganizationManagementRoleSchema } from "#organization-management";

/** Clerk caps an organization at this many members (`clerk-resolver.ts` MAX_MEMBERS). */
export const TEAM_MAX_MEMBERS = 2_000;
/** Roster page size. */
export const TEAM_ROSTER_PAGE_LIMIT = 100;
/** Roster data older than this renders as stale. */
export const TEAM_STALE_AFTER_MS = 2 * 60_000;

export const TeamActorIdSchema = z.string().regex(/^user_[A-Za-z0-9_-]{1,123}$/);
export const TeamRosterCursorSchema = z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);

/**
 * Who a ticket, message or assignment points at: a person or a rabbit. Rabbits and "AI employees" are
 * one concept (WS-6 owns the record); a rabbit with a work role shows in Team with an "Employee" badge.
 */
export const PersonRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("person"), actorId: TeamActorIdSchema }).strict(),
  z.object({ kind: z.literal("rabbit"), rabbitId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/) }).strict(),
]);

/** The Team badge on a rabbit that has a work role (computer, work identity, role). */
export const TEAM_RABBIT_EMPLOYEE_BADGE = "Employee";

export const TeamMembershipIdSchema = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/);

export const TeamMemberSchema = z.object({
  actorId: TeamActorIdSchema,
  displayName: z.string().trim().min(1).max(200),
  emailAddress: z.email().max(320).optional(),
  role: OrganizationManagementRoleSchema,
  joinedAfterInviteRevoked: z.object({
    label: z.literal("Joined after their invite was revoked"),
    membershipId: TeamMembershipIdSchema,
  }).strict().optional(),
  joinedAt: z.iso.datetime().optional(),
}).strict();

export const TeamOrganizationSummarySchema = z.object({
  organizationId: CollaborationOrganizationIdSchema,
  name: z.string().trim().min(1).max(200),
  memberCount: z.number().int().nonnegative().max(TEAM_MAX_MEMBERS),
  membershipEpoch: z.number().int().nonnegative(),
}).strict();

export const TeamRosterPageSchema = z.object({
  organization: TeamOrganizationSummarySchema,
  viewerRole: OrganizationManagementRoleSchema,
  members: z.array(TeamMemberSchema).max(TEAM_ROSTER_PAGE_LIMIT),
  nextCursor: TeamRosterCursorSchema.optional(),
  /** When the projection last positively verified this organization with Clerk. */
  observedAt: z.iso.datetime(),
}).strict();

export const TeamRosterQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(TEAM_ROSTER_PAGE_LIMIT).default(TEAM_ROSTER_PAGE_LIMIT),
  cursor: TeamRosterCursorSchema.optional(),
}).strict();

/** Ordered-stream event: emitted after a membership change commits. Ids and revisions only. */
export const OrgMembershipChangedEventSchema = z.object({
  type: z.literal("org.membership.changed"),
  organizationId: CollaborationOrganizationIdSchema,
  membershipEpoch: z.number().int().nonnegative(),
  occurredAt: z.iso.datetime(),
}).strict();

export type PersonRef = z.infer<typeof PersonRefSchema>;
export type TeamMember = z.infer<typeof TeamMemberSchema>;
export type TeamOrganizationSummary = z.infer<typeof TeamOrganizationSummarySchema>;
export type TeamRosterPage = z.infer<typeof TeamRosterPageSchema>;
export type TeamRosterQuery = z.infer<typeof TeamRosterQuerySchema>;
export type OrgMembershipChangedEvent = z.infer<typeof OrgMembershipChangedEventSchema>;

// ---------------------------------------------------------------------------
// Groups (UI calls them teams) and invites — layer A2 (spec 2789 R-11..R-13, R-18)
// ---------------------------------------------------------------------------

export const TEAM_GROUPS_PER_ORG = 200;
export const TEAM_GROUP_NAME_MAX = 80;
export const TEAM_INVITE_BATCH_MAX = 10;
export const TEAM_INVITE_GROUPS_MAX = 5;
export const TEAM_PENDING_INVITES_PER_ORG = 500;
export const TEAM_INVITE_LINK_MAX_USES = 500;
/** How long after a revoke the same invite may be restored (5 s Undo plus network slack). */
export const TEAM_INVITE_UNDO_WINDOW_MS = 10_000;

export const TeamGroupIdSchema = z.uuid();
export const TeamInviteIdSchema = z.uuid();
export const TeamGroupNameSchema = z.string().trim().min(1).max(TEAM_GROUP_NAME_MAX);

export const OrganizationGroupSchema = z.object({
  groupId: TeamGroupIdSchema,
  name: TeamGroupNameSchema,
  memberCount: z.number().int().nonnegative().max(TEAM_MAX_MEMBERS),
  memberActorIds: z.array(TeamActorIdSchema).max(TEAM_MAX_MEMBERS),
  revision: z.number().int().positive(),
}).strict();

export const OrganizationGroupListSchema = z.object({
  groups: z.array(OrganizationGroupSchema).max(TEAM_GROUPS_PER_ORG),
}).strict();

export const CreateGroupInputSchema = z.object({ name: TeamGroupNameSchema }).strict();
export const RenameGroupInputSchema = z.object({ name: TeamGroupNameSchema, revision: z.number().int().positive() }).strict();

/** Invite list states, including historical states returned by earlier platform versions. */
export const TeamInviteStatusSchema = z.enum(["pending", "not_sent", "waiting_for_approval", "joined", "expired", "revoked", "exhausted"]);

const InviteBaseSchema = z.object({
  inviteId: TeamInviteIdSchema,
  role: OrganizationManagementRoleSchema,
  groupIds: z.array(TeamGroupIdSchema).max(TEAM_INVITE_GROUPS_MAX),
  status: TeamInviteStatusSchema,
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revision: z.number().int().positive(),
});

export const OrganizationInviteSchema = z.discriminatedUnion("kind", [
  InviteBaseSchema.extend({ kind: z.literal("email"), emailAddress: z.email().max(320) }).strict(),
  InviteBaseSchema.extend({ kind: z.literal("fde"), emailAddress: z.email().max(320) }).strict(),
  InviteBaseSchema.extend({
    kind: z.literal("link"),
    /** "Link nw-7Hq2": org prefix plus the code's first four characters. */
    label: z.string().min(1).max(32),
    uses: z.number().int().nonnegative(),
    maxUses: z.number().int().min(1).max(TEAM_INVITE_LINK_MAX_USES),
    waitingForApproval: z.number().int().nonnegative(),
    requireApproval: z.boolean(),
  }).strict(),
]);

/** Every pending invite plus the 100 most recent closed ones. */
export const OrganizationInviteListSchema = z.object({
  invites: z.array(OrganizationInviteSchema).max(TEAM_PENDING_INVITES_PER_ORG + 100),
}).strict();

export const CreateEmailInvitesInputSchema = z.object({
  emailAddresses: z.array(z.email().max(320)).min(1).max(TEAM_INVITE_BATCH_MAX)
    .refine((emails) => new Set(emails.map((email) => email.trim().toLowerCase())).size === emails.length, "Duplicate email"),
  role: OrganizationManagementRoleSchema,
  groupIds: z.array(TeamGroupIdSchema).max(TEAM_INVITE_GROUPS_MAX).default([]),
}).strict();

export const CreateEmailInvitesResultSchema = z.object({
  invites: z.array(OrganizationInviteSchema).max(TEAM_INVITE_BATCH_MAX),
}).strict();

export const CreateInviteLinkInputSchema = z.object({
  role: OrganizationManagementRoleSchema.default("org:member"),
  groupIds: z.array(TeamGroupIdSchema).max(TEAM_INVITE_GROUPS_MAX).default([]),
  expiresInDays: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7),
  maxUses: z.number().int().min(1).max(TEAM_INVITE_LINK_MAX_USES).default(25),
  requireApproval: z.boolean().default(false),
}).strict();

/** The only response that carries the link: the code is never stored or shown again. */
export const CreateInviteLinkResultSchema = z.object({
  invite: OrganizationInviteSchema,
  url: z.url().max(512),
}).strict();

export const UndoRevokeInviteInputSchema = z.object({ revision: z.number().int().positive() }).strict();

export type OrganizationGroup = z.infer<typeof OrganizationGroupSchema>;
export type OrganizationInvite = z.infer<typeof OrganizationInviteSchema>;
export type TeamInviteStatus = z.infer<typeof TeamInviteStatusSchema>;
export type CreateEmailInvitesInput = z.infer<typeof CreateEmailInvitesInputSchema>;
export type CreateInviteLinkInput = z.infer<typeof CreateInviteLinkInputSchema>;
export type CreateInviteLinkResult = z.infer<typeof CreateInviteLinkResultSchema>;

// ---------------------------------------------------------------------------
// Join page and acceptance — layer A3 (spec 2789 R-14..R-17, frames L8.3–L8.5)
// ---------------------------------------------------------------------------

/** 128-bit base62 invite code (22 characters). It travels in request bodies, never in API paths. */
export const InviteCodeSchema = z.string().regex(/^[0-9A-Za-z]{22}$/);

export const JoinCodeInputSchema = z.object({ code: InviteCodeSchema }).strict();

/** Public landing: only bounded display fields; a dead or unknown code reveals nothing it does not have to. */
export const InviteLandingSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("valid"),
    kind: z.enum(["email", "link", "fde"]),
    organizationName: z.string().min(1).max(200),
    inviterName: z.string().min(1).max(200).optional(),
    role: OrganizationManagementRoleSchema,
    /** Email invites only: "l•••@example.com". The full address is never sent. */
    maskedEmail: z.string().min(3).max(320).optional(),
    requiresApproval: z.boolean(),
  }).strict(),
  z.object({ state: z.literal("expired"), organizationName: z.string().min(1).max(200) }).strict(),
  /** Revoked, used up or unknown: one generic answer. */
  z.object({ state: z.literal("invalid") }).strict(),
]);

export const AcceptInviteResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("joined"), organizationId: CollaborationOrganizationIdSchema, organizationName: z.string().min(1).max(200) }).strict(),
  z.object({ status: z.literal("awaiting_approval"), organizationName: z.string().min(1).max(200) }).strict(),
  /** Clerk was unreachable; the platform retries. */
  z.object({ status: z.literal("pending"), organizationName: z.string().min(1).max(200) }).strict(),
  z.object({ status: z.literal("failed") }).strict(),
  z.object({ status: z.literal("email_mismatch") }).strict(),
  z.object({ status: z.literal("invalid") }).strict(),
]);

export const JoinRequestNewInputSchema = z.object({ code: InviteCodeSchema, email: z.email().max(320) }).strict();
export const JoinRequestNewResultSchema = z.object({ accepted: z.literal(true) }).strict();

/** Admin decision on a link join that needs approval. `revision` is the one the join-request list returned. */
export const InviteRedemptionDecisionInputSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("approve"), actorId: TeamActorIdSchema, revision: z.number().int().positive() }).strict(),
  z.object({ decision: z.literal("deny"), actorId: TeamActorIdSchema, revision: z.number().int().positive() }).strict(),
]);

export const TEAM_JOIN_REQUESTS_PAGE_LIMIT = 100;

/** One person waiting for an admin on an approval link. Listed until decided, whatever the link's state. */
export const JoinRequestSchema = z.object({
  inviteId: TeamInviteIdSchema,
  actorId: TeamActorIdSchema,
  displayName: z.string().trim().min(1).max(200).optional(),
  emailAddress: z.email().max(320).optional(),
  /** The link they used ("Link nw-7Hq2") and the role it gives. */
  label: z.string().min(1).max(32),
  role: OrganizationManagementRoleSchema,
  requestedAt: z.iso.datetime(),
  revision: z.number().int().positive(),
}).strict();

export const JoinRequestPageSchema = z.object({
  requests: z.array(JoinRequestSchema).max(TEAM_JOIN_REQUESTS_PAGE_LIMIT),
  nextCursor: TeamRosterCursorSchema.optional(),
}).strict();

export const JoinRequestQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(TEAM_JOIN_REQUESTS_PAGE_LIMIT).default(50),
  cursor: TeamRosterCursorSchema.optional(),
}).strict();

export type JoinRequest = z.infer<typeof JoinRequestSchema>;
export type JoinRequestPage = z.infer<typeof JoinRequestPageSchema>;
export type InviteLanding = z.infer<typeof InviteLandingSchema>;
export type AcceptInviteResult = z.infer<typeof AcceptInviteResultSchema>;
export type InviteRedemptionDecisionInput = z.infer<typeof InviteRedemptionDecisionInputSchema>;

// ---------------------------------------------------------------------------
// Viewer card, access requests, removal — layer B2 (spec 2789 R-22..R-25;
// frames L9.2, L9.3, L9.4, A.2). Creator-hosted apps: approve turns the org
// audience on; no per-person grants (Principle VII).
// ---------------------------------------------------------------------------

export const ACCESS_REQUEST_MESSAGE_MAX = 280;
export const ACCESS_REQUEST_TTL_MS = 14 * 24 * 60 * 60_000;
export const ACCESS_REQUESTS_PER_APP = 200;

export const AppScopeIdSchema = z.uuid();
export const AccessRequestIdSchema = z.uuid();
export const AccessLevelSchema = z.enum(["view", "use", "edit", "own"]);

/** The viewer's first-open card. `no_access` is the one generic answer for non-members and unknown apps. */
export const AppViewerSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("open"),
    scopeId: AppScopeIdSchema,
    appName: z.string().min(1).max(200),
    sharedBy: z.string().min(1).max(200),
    organizationName: z.string().min(1).max(200),
    /**
     * What the viewer can do, from the share's readiness on the owner's computer (`ready`: Can use,
     * `blocked`: View only). Absent while that computer has not published it; never assume Can use.
     */
    level: z.enum(["Can use", "View only", "Owner"]).optional(),
    openPath: z.string().regex(/^\/shared\/app\/[0-9a-f-]{36}$/),
  }).strict(),
  z.object({
    state: z.literal("request"),
    scopeId: AppScopeIdSchema,
    appName: z.string().min(1).max(200),
    sharedBy: z.string().min(1).max(200),
    organizationName: z.string().min(1).max(200),
    /** Set when the owner stopped sharing (L9.4). */
    removed: z.object({ by: z.string().min(1).max(200), at: z.iso.datetime() }).strict().optional(),
    /** The viewer's open request. `approving`: the owner approved and the org share is being turned on. */
    pendingRequest: z.object({
      requestId: AccessRequestIdSchema,
      createdAt: z.iso.datetime(),
      state: z.enum(["pending", "approving"]),
    }).strict().optional(),
  }).strict(),
  /** The owner, while the org share is not live: their app opens from their own Desktop, not the shared route. */
  z.object({
    state: z.literal("owner"),
    scopeId: AppScopeIdSchema,
    appName: z.string().min(1).max(200),
    organizationName: z.string().min(1).max(200),
  }).strict(),
  z.object({ state: z.literal("no_access") }).strict(),
]);

export const CreateAccessRequestInputSchema = z.object({
  level: AccessLevelSchema.default("use"),
  message: z.string().trim().max(ACCESS_REQUEST_MESSAGE_MAX).optional(),
}).strict();

export const AccessRequestSchema = z.object({
  requestId: AccessRequestIdSchema,
  scopeId: AppScopeIdSchema,
  requester: z.object({ actorId: TeamActorIdSchema, displayName: z.string().min(1).max(200) }).strict(),
  requestedLevel: AccessLevelSchema,
  /** Creator-hosted apps can only grant Can use (org audience on); higher levels are shown, not offered. */
  grantableLevel: z.literal("use"),
  message: z.string().max(ACCESS_REQUEST_MESSAGE_MAX).optional(),
  /**
   * `approving` is approved-pending-activation: the owner approved, and the request becomes `approved`
   * only once the owner's computer has turned the org audience on. Until then nobody gained access.
   */
  state: z.enum(["pending", "approving", "approved", "denied", "expired"]),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revision: z.number().int().positive(),
}).strict();

export const AccessRequestListSchema = z.object({ requests: z.array(AccessRequestSchema).max(ACCESS_REQUESTS_PER_APP) }).strict();

export const AccessDecisionInputSchema = z.discriminatedUnion("decision", [
  /** Approving a creator-hosted app turns its org audience on: the owner confirms "Everyone in <org> can open it". */
  z.object({ decision: z.literal("approve"), revision: z.number().int().positive(), confirmOrgWide: z.literal(true) }).strict(),
  z.object({ decision: z.literal("deny"), revision: z.number().int().positive() }).strict(),
]);

export type AppViewer = z.infer<typeof AppViewerSchema>;
export type AccessRequest = z.infer<typeof AccessRequestSchema>;
export type AccessDecisionInput = z.infer<typeof AccessDecisionInputSchema>;
