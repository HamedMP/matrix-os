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

export const TeamMemberSchema = z.object({
  actorId: TeamActorIdSchema,
  displayName: z.string().trim().min(1).max(200),
  emailAddress: z.email().max(320).optional(),
  role: OrganizationManagementRoleSchema,
  /** Omitted until the projection keeps the membership's creation time (its update time is not a join date). */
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
