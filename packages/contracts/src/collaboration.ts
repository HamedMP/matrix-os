import { CollaborationOrganizationIdSchema } from "#collaboration-identity";
import { z } from "zod/v4";
import { CanonicalChatExecutionRootRefSchema } from "#canonical-chat-primitives";

import {
  CanonicalChatApprovalDecisionSchema,
  CanonicalChatStoredMessagePartSchema,
  CanonicalChatModelSelectionSchema,
} from "#canonical-chat";
import { boundedDisplayText, boundedText, referenceId } from "#legacy-contract-primitives";

/** 48 KiB becomes 64 KiB of base64, leaving 32 KiB for the complete directory envelope. */
export const COLLABORATIVE_APP_ICON_MAX_BYTES = 48 * 1024;
export const COLLABORATIVE_APP_ICON_MAX_DIMENSION = 96;
export const CollaborativeAppThumbnailSchema = z.object({
  contentType: z.literal("image/png"),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  base64: z.string().min(16).max(4 * Math.ceil(COLLABORATIVE_APP_ICON_MAX_BYTES / 3))
    .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
}).strict();

export const COLLABORATION_HTTP_BODY_LIMIT = 96 * 1024;
export const COLLABORATION_MESSAGE_BYTE_LIMIT = 64 * 1024;
export const COLLABORATION_PAGE_LIMIT = 100;
export const COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT = 32 * 1024;
export const COLLABORATION_TERMINAL_FRAME_BYTE_LIMIT = 64 * 1024;
export const COLLABORATION_CLIENT_REQUEST_ID_HEADER = "x-matrix-client-request-id";
export const COLLABORATION_EXPECTED_REVISION_HEADER = "x-matrix-expected-revision";
export const COLLABORATION_EXPECTED_MEMBER_REVISION_HEADER = "x-matrix-expected-member-revision";

export const CollaborationIdSchema = z.uuid();
export const CollaborationActorIdSchema = z.string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid actor identifier");
export const CollaborationInvitationIdentifierSchema = z.string()
  .trim()
  .min(1)
  .max(320)
  .regex(/^[^\u0000-\u001F\u007F]+$/, "Invalid invitation identifier");
export { CollaborationOrganizationIdSchema } from "#collaboration-identity";
/** Opaque `GET /api/organizations/:orgId/members` page cursor, as the platform issues it. */
export const CollaborationOrganizationMembersCursorSchema = z.string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/, "Invalid organization member cursor");
export const CollaborationInvitationIdentifierRequestSchema = z.object({
  identifier: CollaborationInvitationIdentifierSchema,
  organizationId: CollaborationOrganizationIdSchema,
}).strict();
export const CollaborationRuntimeIdSchema = referenceId(128);
export const CollaborationResourceIdSchema = referenceId(160);
export const CollaborationRevisionSchema = z.string()
  .regex(/^(?:0|[1-9][0-9]{0,18})$/, "Invalid decimal revision");
export const CollaborationRoleSchema = z.enum(["owner", "editor", "viewer"]);
export const CollaborationInviteRoleSchema = z.enum(["editor", "viewer"]);
/** S12: file, folder and app instances are shareable standalone with the same two presets. */
export const CollaborationScopeKindSchema = z.enum(["chat", "terminal", "project", "file", "folder", "app"]);
export const CollaborationMembershipModeSchema = z.enum(["direct", "inherited"]);
export const CollaborationLifecycleSchema = z.enum([
  "private",
  "preparing",
  "shared",
  "archived",
  "deleting",
  "deleted",
  "recovering",
]);
export const CollaborationSafeErrorCodeSchema = z.enum([
  "not_found",
  "unauthorized",
  "forbidden",
  "invalid_request",
  "conflict",
  "capacity",
  "expired",
  "unavailable",
  "read_only",
  "rate_limited",
]);

export const CollaborationParticipantSchema = z.object({
  actorId: CollaborationActorIdSchema,
  displayName: boundedDisplayText(120, 512),
}).strict();

export const CollaborationCapabilitiesSchema = z.object({
  read: z.boolean(),
  discuss: z.boolean(),
  manageMembers: z.boolean(),
  requestAi: z.boolean(),
  observeTerminal: z.boolean().default(false),
  controlTerminal: z.boolean().default(false),
  stopTerminal: z.boolean().default(false),
}).strict();

export const CollaborationScopeSchema = z.object({
  id: CollaborationIdSchema,
  ownerId: CollaborationActorIdSchema,
  organizationId: CollaborationOrganizationIdSchema.optional(),
  kind: CollaborationScopeKindSchema,
  resourceId: CollaborationResourceIdSchema,
  parentScopeId: CollaborationIdSchema.optional(),
  membershipMode: CollaborationMembershipModeSchema,
  lifecycle: CollaborationLifecycleSchema,
  revision: CollaborationRevisionSchema,
  authEpoch: CollaborationRevisionSchema,
  authorityGeneration: CollaborationRevisionSchema,
  role: CollaborationRoleSchema,
  capabilities: CollaborationCapabilitiesSchema,
}).strict().superRefine((value, context) => {
  if (value.membershipMode === "direct" && value.parentScopeId !== undefined) {
    context.addIssue({ code: "custom", message: "Direct scopes cannot have a parent" });
  }
  if (value.membershipMode === "inherited" && value.parentScopeId === undefined) {
    context.addIssue({ code: "custom", message: "Inherited scopes require a parent" });
  }
});

export const CollaborationCanonicalTerminalIncarnationSchema = z.string().regex(/^ti_[a-f0-9]{32}$/);

export const CollaborationScopePreflightRequestSchema = z.object({
  kind: CollaborationScopeKindSchema,
  resourceId: CollaborationResourceIdSchema,
  organizationId: CollaborationOrganizationIdSchema,
  expectedTerminalIncarnation: CollaborationCanonicalTerminalIncarnationSchema.optional(),
}).strict().refine((value) => value.expectedTerminalIncarnation === undefined || value.kind === "terminal");

export const CollaborationScopePreflightResponseSchema = z.object({
  eligible: z.boolean(),
  /** `project_access`: the resource belongs to a project; manage it through that project's access (spec 2789 §19 TS-03). */
  reason: z.enum(["active_work", "unsupported", "unavailable", "organization_mismatch", "project_access"]).optional(),
  resourceRevision: CollaborationRevisionSchema,
  confirmationToken: z.string().min(64).max(4_096).regex(/^[A-Za-z0-9_.-]+$/).optional(),
  existingScopeId: CollaborationIdSchema.optional(),
  existingLifecycle: CollaborationLifecycleSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.eligible !== (value.confirmationToken !== undefined)) {
    context.addIssue({ code: "custom", message: "Eligible preflights require confirmation" });
  }
});

export const CollaborationCreateScopeRequestSchema = z.object({
  kind: CollaborationScopeKindSchema,
  resourceId: CollaborationResourceIdSchema,
  organizationId: CollaborationOrganizationIdSchema,
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
  confirmationToken: z.string().min(64).max(4_096).regex(/^[A-Za-z0-9_.-]+$/),
}).strict();

export const CollaborationMemberStatusSchema = z.enum([
  "pending",
  "accepted",
  "revoked",
  "expired",
]);

export const CollaborationMemberSchema = z.object({
  actor: CollaborationParticipantSchema,
  role: CollaborationRoleSchema,
  status: CollaborationMemberStatusSchema,
  invitationId: CollaborationIdSchema.optional(),
  revision: CollaborationRevisionSchema,
  joinedAt: z.iso.datetime().optional(),
  updatedAt: z.iso.datetime(),
}).strict();

export const CollaborationInvitationSchema = z.object({
  id: CollaborationIdSchema,
  scopeId: CollaborationIdSchema,
  owner: CollaborationParticipantSchema,
  target: CollaborationParticipantSchema,
  scopeKind: CollaborationScopeKindSchema,
  role: CollaborationInviteRoleSchema,
  status: CollaborationMemberStatusSchema,
  expiresAt: z.iso.datetime(),
  // Acceptance is a scope mutation, so this is the optimistic concurrency
  // revision callers must send as expectedRevision when accepting.
  revision: CollaborationRevisionSchema.describe("Current collaboration scope revision"),
}).strict();

const CollaborationConditionalMutationSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationCreateInvitationRequestSchema = z.object({
  identifier: CollaborationInvitationIdentifierSchema,
  role: CollaborationInviteRoleSchema,
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationAcceptInvitationRequestSchema = CollaborationConditionalMutationSchema;
export const CollaborationDeclineInvitationRequestSchema = CollaborationConditionalMutationSchema;

export const CollaborationMemberPatchRequestSchema = z.object({
  role: CollaborationInviteRoleSchema,
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
  expectedMemberRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationRevokeRequestSchema = CollaborationConditionalMutationSchema.extend({
  expectedMemberRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationDeleteConditionSchema = CollaborationRevokeRequestSchema;

const CollaborationLifecycleBaseSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationLifecycleRequestSchema = z.discriminatedUnion("type", [
  CollaborationLifecycleBaseSchema.extend({ type: z.literal("archive") }).strict(),
  CollaborationLifecycleBaseSchema.extend({ type: z.literal("restore") }).strict(),
  CollaborationLifecycleBaseSchema.extend({ type: z.literal("export") }).strict(),
  CollaborationLifecycleBaseSchema.extend({ type: z.literal("delete") }).strict(),
  CollaborationLifecycleBaseSchema.extend({
    type: z.literal("transfer"),
    successorActorId: CollaborationActorIdSchema,
    expectedMemberRevision: CollaborationRevisionSchema,
  }).strict(),
  CollaborationLifecycleBaseSchema.extend({ type: z.literal("recover") }).strict(),
]);

export const CollaborationOperationSchema = z.object({
  id: CollaborationIdSchema,
  scopeId: CollaborationIdSchema,
  type: z.enum(["archive", "restore", "export", "delete", "transfer", "recover"]),
  status: z.enum(["accepted", "completed", "failed"]),
  revision: CollaborationRevisionSchema,
  exportId: CollaborationIdSchema.optional(),
  createdAt: z.iso.datetime(),
}).strict();

export const CollaborationProjectInventoryItemSchema = z.object({
  kind: z.enum(["file", "chat", "app", "layout", "terminal"]),
  id: z.string().min(1).max(4_096),
  revision: CollaborationRevisionSchema,
  compatibility: z.enum(["ready", "blocked"]),
  blocker: z.string().min(1).max(96).regex(/^[a-z][a-z0-9_]{0,95}$/).optional(),
  incarnation: z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/).optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  byteCount: z.number().int().nonnegative().max(100 * 1024 * 1024 * 1024).optional(),
  executionRoot: CanonicalChatExecutionRootRefSchema.optional(),
  rootFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  branch: z.string().min(1).max(255).optional(),
  dirty: z.boolean().optional(),
}).strict().superRefine((item, context) => {
  if (item.compatibility === "blocked" && !item.blocker) {
    context.addIssue({ code: "custom", path: ["blocker"], message: "Blocked project items require a reason" });
  }
  if (item.compatibility === "ready" && item.blocker) {
    context.addIssue({ code: "custom", path: ["blocker"], message: "Ready project items cannot have a blocker" });
  }
});

export const CollaborationProjectExternalReferenceSchema = z.object({
  kind: z.enum(["chat", "app", "layout", "terminal"]),
  id: z.string().min(1).max(4_096),
  revision: CollaborationRevisionSchema,
}).strict();

export const CollaborationProjectMembershipEffectSchema = z.object({
  actor: CollaborationParticipantSchema,
  role: CollaborationInviteRoleSchema,
  effect: z.enum(["join_project", "retain_item_only", "end_item_grant"]),
  resourceKind: z.enum(["chat", "terminal"]).optional(),
  resourceId: z.string().min(1).max(4_096).optional(),
}).strict().superRefine((effect, context) => {
  const itemEffect = effect.effect !== "join_project";
  if (itemEffect !== (effect.resourceKind !== undefined && effect.resourceId !== undefined)) {
    context.addIssue({ code: "custom", message: "Item membership effects require one affected resource" });
  }
});

export const CollaborationProjectGitSetupSchema = z.object({
  identity: z.object({
    status: z.enum(["ready", "missing", "unavailable"]),
    label: z.string().min(1).max(800).optional(),
  }).strict(),
  forgeCredential: z.object({ status: z.enum(["ready", "missing", "unavailable"]) }).strict(),
}).strict();

export type CollaborationProjectGitSetup = z.infer<typeof CollaborationProjectGitSetupSchema>;

export const CollaborationProjectInventorySchema = z.object({
  scopeId: CollaborationIdSchema,
  projectId: CollaborationResourceIdSchema,
  projectRevision: CollaborationRevisionSchema,
  scopeRevision: CollaborationRevisionSchema,
  ownedItems: z.array(CollaborationProjectInventoryItemSchema).max(100_000),
  externalReferences: z.array(CollaborationProjectExternalReferenceSchema).max(100_000),
  blockers: z.array(z.object({
    kind: z.enum(["file", "chat", "app", "layout", "terminal"]),
    id: z.string().min(1).max(4_096),
    code: z.string().min(1).max(96).regex(/^[a-z][a-z0-9_]{0,95}$/),
  }).strict()).max(100_000),
  membershipEffects: z.array(CollaborationProjectMembershipEffectSchema).max(1_000),
  gitSetup: CollaborationProjectGitSetupSchema.optional(),
  inventoryHash: z.string().regex(/^[a-f0-9]{64}$/),
  membershipHash: z.string().regex(/^[a-f0-9]{64}$/),
  inventoryToken: z.string().min(64).max(4_096).regex(/^[A-Za-z0-9_.-]+$/),
  expiresAt: z.iso.datetime(),
}).strict();

export const CollaborationProjectAccessReadinessSchema = z.object({
  scopeId: CollaborationIdSchema,
  chatRoots: z.array(z.object({
    chatId: z.string().min(1).max(4_096),
    executionRoot: CanonicalChatExecutionRootRefSchema.optional(),
    branch: z.string().min(1).max(255).optional(),
    dirty: z.boolean().optional(),
    readiness: z.enum(["ready", "blocked"]),
  }).strict()).max(10_000),
  gitSetup: CollaborationProjectGitSetupSchema,
}).strict();
export type CollaborationProjectAccessReadiness = z.infer<typeof CollaborationProjectAccessReadinessSchema>;

export const CollaborationProjectConfirmRequestSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedScopeRevision: CollaborationRevisionSchema,
  expectedProjectRevision: CollaborationRevisionSchema,
  inventoryHash: z.string().regex(/^[a-f0-9]{64}$/),
  membershipHash: z.string().regex(/^[a-f0-9]{64}$/),
  inventoryToken: z.string().min(64).max(4_096).regex(/^[A-Za-z0-9_.-]+$/),
}).strict();

export const CollaborationProjectUnshareRequestSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationProjectUnshareResponseSchema = z.object({
  scopeId: CollaborationIdSchema,
  lifecycle: z.literal("private"),
  revision: CollaborationRevisionSchema,
}).strict();

/** Spec 2789 §19: the owner stops sharing a standalone (direct) Chat; `expectedRevision` is the scope revision. */
export const CollaborationScopeStopRequestSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
}).strict();

/** The 409 `code` values a refused stop names, besides the generic `conflict`. */
export const CollaborationScopeStopConflictSchema = z.enum(["already_stopped", "stale_revision", "project_access"]);

const StopCountSchema = z.number().int().min(0).max(1_000_000);

export const CollaborationScopeStopReceiptSchema = z.object({
  scope: z.object({
    id: CollaborationIdSchema,
    lifecycle: z.literal("private"),
    revision: CollaborationRevisionSchema,
    authorityGeneration: CollaborationRevisionSchema,
  }).strict(),
  stoppedAt: z.iso.datetime(),
  revokedGrants: StopCountSchema,
  revokedInvitations: StopCountSchema,
  cancelledQueuedTurns: StopCountSchema,
}).strict();

export const CollaborationProjectTransitionSchema = z.object({
  id: CollaborationIdSchema,
  scopeId: CollaborationIdSchema,
  status: z.enum(["prepared", "staging", "fenced", "committing", "active", "failed", "recovering"]),
  inventoryRevision: CollaborationRevisionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  errorCode: z.enum(["inventory_changed", "resource_blocked", "unavailable"]).optional(),
}).strict();

export const CollaborationProjectSchema = z.object({
  id: CollaborationResourceIdSchema,
  scopeId: CollaborationIdSchema,
  status: z.enum(["active", "archived"]),
  resources: z.array(z.object({
    kind: z.enum(["file", "chat", "app", "layout", "terminal"]),
    id: z.string().min(1).max(4_096),
    revision: CollaborationRevisionSchema,
    readiness: z.enum(["ready", "blocked"]),
    incarnation: z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/).optional(),
  }).strict()).max(100_000),
}).strict();

/** Most Chats a shared project overview lists; larger projects show the most recently updated. */
export const COLLABORATION_PROJECT_OVERVIEW_MAX_CHATS = 200;

/**
 * A shared project as its members see it: its name and the Chats they can open. Each Chat is its
 * own inherited scope, so members open it through `scopeId` with access derived from the project.
 */
export const CollaborationProjectOverviewSchema = z.object({
  projectId: CollaborationResourceIdSchema,
  scopeId: CollaborationIdSchema,
  name: boundedDisplayText(200, 1_024),
  status: z.enum(["active", "archived"]),
  chats: z.array(z.object({
    scopeId: CollaborationIdSchema,
    chatId: CollaborationResourceIdSchema,
    title: boundedDisplayText(200, 1_024),
    updatedAt: z.iso.datetime({ offset: true }),
  }).strict()).max(COLLABORATION_PROJECT_OVERVIEW_MAX_CHATS),
}).strict();

const CollaborationExportMemberSchema = z.object({
  actorId: CollaborationActorIdSchema,
  role: CollaborationRoleSchema,
  status: CollaborationMemberStatusSchema,
  revision: CollaborationRevisionSchema,
  joinedAt: z.iso.datetime().optional(),
}).strict();

const CollaborationExportAuditSchema = z.object({
  actorId: CollaborationActorIdSchema,
  action: z.string().min(1).max(80),
  outcome: z.string().min(1).max(40),
  revision: CollaborationRevisionSchema,
  reasonCode: z.string().min(1).max(80).optional(),
  createdAt: z.iso.datetime(),
}).strict();

const CollaborationExportChatMessageSchema = z.object({
  id: CollaborationResourceIdSchema,
  sequence: CollaborationRevisionSchema,
  role: z.enum(["user", "assistant", "tool", "system"]),
  state: z.enum(["pending", "committed", "failed"]),
  purpose: z.enum(["discussion", "ai_request", "assistant", "system"]),
  actorId: CollaborationActorIdSchema.optional(),
  parts: z.array(CanonicalChatStoredMessagePartSchema).min(1).max(64),
  createdAt: z.iso.datetime(),
}).strict().superRefine((message, context) => {
  message.parts.forEach((part, index) => {
    if (part.type === "attachment_reference" && part.ownerReference !== undefined) {
      context.addIssue({ code: "custom", path: ["parts", index, "ownerReference"], message: "Owner references are private" });
    }
  });
});

const CollaborationScopeExportBaseSchema = z.object({
  version: z.literal(1),
  id: CollaborationIdSchema,
  scopeId: CollaborationIdSchema,
  exportedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  members: z.array(CollaborationExportMemberSchema).max(8),
  audit: z.array(CollaborationExportAuditSchema).max(10_000),
});

const CollaborationChatScopeExportSchema = CollaborationScopeExportBaseSchema.extend({
  scope: z.object({
    kind: z.literal("chat"),
    resourceId: CollaborationResourceIdSchema,
    lifecycle: CollaborationLifecycleSchema,
    revision: CollaborationRevisionSchema,
  }).strict(),
  chat: z.object({
    id: CollaborationResourceIdSchema,
    title: boundedDisplayText(200, 1_024),
    lifecycle: z.enum(["active", "archived"]),
    revision: CollaborationRevisionSchema,
    messages: z.array(CollaborationExportChatMessageSchema).max(100_000),
    attachments: z.array(z.object({
      id: CollaborationResourceIdSchema,
      messageId: CollaborationResourceIdSchema,
      kind: z.enum(["file", "image", "diff", "structured_ref"]),
      label: boundedDisplayText(512, 2_048),
      mimeType: z.string().min(1).max(256).optional(),
      sizeBytes: z.number().int().nonnegative().optional(),
    }).strict()).max(100_000),
  }).strict(),
}).strict();

const CollaborationTerminalScopeExportSchema = CollaborationScopeExportBaseSchema.extend({
  scope: z.object({
    kind: z.literal("terminal"),
    resourceId: CollaborationResourceIdSchema,
    lifecycle: CollaborationLifecycleSchema,
    revision: CollaborationRevisionSchema,
  }).strict(),
  discussion: z.array(z.object({
    id: CollaborationResourceIdSchema,
    scopeId: CollaborationIdSchema,
    sequence: CollaborationRevisionSchema,
    actor: CollaborationParticipantSchema,
    text: boundedText(65_536, COLLABORATION_MESSAGE_BYTE_LIMIT),
    createdAt: z.iso.datetime(),
  }).strict()).max(100_000),
}).strict();

export const CollaborationScopeExportSchema = z.union([
  CollaborationChatScopeExportSchema,
  CollaborationTerminalScopeExportSchema,
]);

export const CollaborationUserStateSchema = z.object({
  readThroughSeq: CollaborationRevisionSchema,
  pinned: z.boolean(),
  muted: z.boolean(),
  lastOpenedAt: z.iso.datetime().optional(),
}).strict();

export const CollaborationUserStatePatchSchema = z.object({
  readThroughSeq: CollaborationRevisionSchema.optional(),
  pinned: z.boolean().optional(),
  muted: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
  message: "At least one user-state field is required",
});

export const CollaborationCreateDiscussionRequestSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
  text: boundedText(65_536, COLLABORATION_MESSAGE_BYTE_LIMIT),
}).strict();

export const CollaborationHumanMessageSchema = z.object({
  id: CollaborationResourceIdSchema,
  chatId: CollaborationResourceIdSchema,
  sequence: CollaborationRevisionSchema,
  purpose: z.literal("discussion"),
  actor: CollaborationParticipantSchema,
  text: boundedText(65_536, COLLABORATION_MESSAGE_BYTE_LIMIT),
  createdAt: z.iso.datetime(),
}).strict();

export const CollaborationDiscussionMessageSchema = z.object({
  id: CollaborationResourceIdSchema,
  scopeId: CollaborationIdSchema,
  sequence: CollaborationRevisionSchema,
  actor: CollaborationParticipantSchema,
  text: boundedText(65_536, COLLABORATION_MESSAGE_BYTE_LIMIT),
  createdAt: z.iso.datetime(),
}).strict();

export const CollaborationDiscussionMessagesResponseSchema = z.object({
  messages: z.array(CollaborationDiscussionMessageSchema).max(COLLABORATION_PAGE_LIMIT),
  latestSequence: CollaborationRevisionSchema,
}).strict();

export const CollaborationDiscussionUserStateSchema = z.object({
  readThroughSeq: CollaborationRevisionSchema,
  lastOpenedAt: z.iso.datetime().optional(),
}).strict();

export const CollaborationDiscussionUserStatePatchSchema = z.object({
  readThroughSeq: CollaborationRevisionSchema,
}).strict();

export const CollaborationChatSchema = z.object({
  id: CollaborationResourceIdSchema,
  scopeId: CollaborationIdSchema,
  title: boundedDisplayText(200, 1_024),
  lifecycle: z.enum(["active", "archived"]),
  revision: CollaborationRevisionSchema,
  messageCount: CollaborationRevisionSchema,
  lastMessagePreview: boundedDisplayText(512, 2_048).optional(),
}).strict();

export const CollaborationSharedChatMessageSchema = z.object({
  id: CollaborationResourceIdSchema,
  chatId: CollaborationResourceIdSchema,
  sequence: CollaborationRevisionSchema,
  role: z.enum(["user", "assistant", "tool", "system"]),
  state: z.enum(["pending", "committed", "failed"]),
  purpose: z.enum(["discussion", "ai_request", "assistant", "system"]),
  actor: CollaborationParticipantSchema,
  parts: z.array(CanonicalChatStoredMessagePartSchema).min(1).max(64),
  createdAt: z.iso.datetime(),
}).strict().superRefine((message, context) => {
  message.parts.forEach((part, index) => {
    if (part.type === "attachment_reference" && part.ownerReference !== undefined) {
      context.addIssue({ code: "custom", path: ["parts", index, "ownerReference"], message: "Owner references are private" });
    }
  });
});

export const CollaborationChatMessagesResponseSchema = z.object({
  messages: z.array(CollaborationSharedChatMessageSchema).max(COLLABORATION_PAGE_LIMIT),
}).strict();

export const CollaborationAiRequestStateSchema = z.enum([
  "queued",
  "claimed",
  "running",
  "waiting_for_approval",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "unauthorized",
  "unavailable",
]);

export const CollaborationCreateAiRequestSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
  text: boundedText(65_536, COLLABORATION_MESSAGE_BYTE_LIMIT),
}).strict();

export const CollaborationAiRequestControlSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  expectedRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationApprovalDecisionRequestSchema = CollaborationAiRequestControlSchema.extend({
  runId: CollaborationResourceIdSchema,
  decision: CanonicalChatApprovalDecisionSchema,
}).strict();

export const CollaborationAiRequestSchema = z.object({
  id: CollaborationResourceIdSchema,
  chatId: CollaborationResourceIdSchema,
  acceptedSequence: CollaborationRevisionSchema,
  actor: CollaborationParticipantSchema,
  state: CollaborationAiRequestStateSchema,
  text: boundedText(65_536, COLLABORATION_MESSAGE_BYTE_LIMIT),
  selection: CanonicalChatModelSelectionSchema,
  retryOfRequestId: CollaborationResourceIdSchema.optional(),
  runId: CollaborationResourceIdSchema.optional(),
  /** Canonical prompt identity for inline status; absent until the request is claimed. */
  messageId: CollaborationResourceIdSchema.optional(),
  /** S09: why the home lost an `interrupted` run; only the requesting member may resubmit it. */
  interruptedReason: z.enum(["gateway_restart", "scope_runtime_crash", "run_unit_exit", "control_partition"]).optional(),
  /** S09: who cancelled a `cancelled` request (the requesting member or the scope owner). */
  decidedBy: z.object({
    actorId: z.string().min(1).max(128),
    relation: z.enum(["requester", "scope_owner"]),
  }).strict().optional(),
  acceptedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).strict();

export const CollaborationAiRequestAcceptedResponseSchema = z.object({
  request: CollaborationAiRequestSchema,
  resourceRevision: CollaborationRevisionSchema,
}).strict();

export const CollaborationApprovalSchema = z.object({
  approvalId: CollaborationResourceIdSchema,
  runId: CollaborationResourceIdSchema,
  requestId: CollaborationResourceIdSchema,
  title: boundedDisplayText(160, 640),
  risk: z.enum(["low", "medium", "high"]),
  allowedDecisions: z.array(CanonicalChatApprovalDecisionSchema).min(1).max(4),
  state: z.enum(["pending", "accepted", "completed", "reconciling"]),
}).strict();

export const CollaborationAiRequestsResponseSchema = z.object({
  requests: z.array(CollaborationAiRequestSchema).max(COLLABORATION_PAGE_LIMIT),
  approvals: z.array(CollaborationApprovalSchema).max(COLLABORATION_PAGE_LIMIT),
  capability: z.object({
    status: z.enum([
      "available", "unavailable", "owner_binding_required", "owner_reconnect_required",
    ]),
    effectiveSelection: CanonicalChatModelSelectionSchema.optional(),
  }).strict(),
  resourceRevision: CollaborationRevisionSchema,
}).strict();

const CollaborationDirectoryBaseSchema = z.object({
  scopeId: CollaborationIdSchema,
  runtimeId: CollaborationRuntimeIdSchema,
  ownerId: CollaborationActorIdSchema,
  kind: CollaborationScopeKindSchema,
  authorityGeneration: z.number().int().positive(),
});

/**
 * S06 / T032: discovery is a platform metadata projection. `resource` is filled by
 * the client from the resource's home; when that home is unreachable or denies the
 * caller, or the platform no longer recognizes the caller (`unauthenticated`), the
 * client marks the item with `home` instead. A pending grant this member has not
 * opened yet appears as `organization_pending` (S04 activation): an organization-wide
 * grant, or one addressed to this member alone. Both open the same way, by accepting
 * `grantId` on the home, so every client handles them identically.
 */
export const CollaborationDiscoveryHomeStateSchema = z.enum(["offline", "denied", "unauthenticated"]);

export const CollaborationDiscoveryItemSchema = z.discriminatedUnion("status", [
  CollaborationDirectoryBaseSchema.extend({
    status: z.literal("invited"),
    invitationId: CollaborationIdSchema,
    organizationId: CollaborationOrganizationIdSchema.optional(),
    resource: CollaborationInvitationSchema.optional(),
    home: CollaborationDiscoveryHomeStateSchema.optional(),
  }).strict(),
  CollaborationDirectoryBaseSchema.extend({
    status: z.literal("accepted"),
    organizationId: CollaborationOrganizationIdSchema.optional(),
    resource: z.union([
      z.object({
        scope: CollaborationScopeSchema.refine((scope) => scope.kind === "chat"),
        chat: CollaborationChatSchema,
      }).strict(),
      z.object({
        scope: CollaborationScopeSchema.refine((scope) => scope.kind === "terminal"),
        terminal: z.lazy(() => CollaborationTerminalSchema),
      }).strict(),
      z.object({
        scope: CollaborationScopeSchema.refine((scope) => scope.kind === "project"),
        project: CollaborationProjectSchema,
        /** The project's name and Chats, read by the client from the home; absent from an older home. */
        overview: CollaborationProjectOverviewSchema.optional(),
      }).strict(),
    ]).optional(),
    home: CollaborationDiscoveryHomeStateSchema.optional(),
  }).strict(),
  CollaborationDirectoryBaseSchema.extend({
    status: z.literal("organization_pending"),
    organizationId: CollaborationOrganizationIdSchema,
    grantId: CollaborationIdSchema,
    home: CollaborationDiscoveryHomeStateSchema.optional(),
  }).strict(),
]).superRefine((item, context) => {
  if (item.status === "organization_pending" || item.resource === undefined) return;
  const kind = item.status === "invited" ? item.resource.scopeKind : item.resource.scope.kind;
  if (item.kind !== kind) context.addIssue({ code: "custom", path: ["kind"], message: "Directory kind mismatch" });
  if (item.status === "invited" && item.scopeId !== item.resource.scopeId) {
    context.addIssue({ code: "custom", path: ["scopeId"], message: "Directory scope mismatch" });
  }
  if (item.status === "accepted" && item.scopeId !== item.resource.scope.id) {
    context.addIssue({ code: "custom", path: ["scopeId"], message: "Directory scope mismatch" });
  }
});

export const CollaborationDiscoveryResponseSchema = z.object({
  items: z.array(CollaborationDiscoveryItemSchema).max(100),
  nextCursor: z.string().min(1).max(512).optional(),
}).strict();

export const CollaborationPageRequestSchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(COLLABORATION_PAGE_LIMIT).default(50),
}).strict();

export const CollaborationActorProofPurposeSchema = z.enum(["http", "events", "terminal"]);
export const CollaborationActorProofSchema = z.object({
  version: z.literal(1),
  keyId: referenceId(80),
  actorId: CollaborationActorIdSchema,
  ownerId: CollaborationActorIdSchema,
  runtimeId: CollaborationRuntimeIdSchema,
  scopeId: CollaborationIdSchema.optional(),
  purpose: CollaborationActorProofPurposeSchema,
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().min(1).max(512).regex(/^\/(?!\/)[^?#]*$/, "Invalid canonical path"),
  query: z.string().max(512),
  bodyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  conditionalHeadersDigest: z.string().regex(/^[a-f0-9]{64}$/),
  nonce: z.string().regex(/^[a-f0-9]{32,128}$/),
  issuedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
}).strict();

export const CollaborationSignedActorProofSchema = z.object({
  proof: CollaborationActorProofSchema,
  signature: z.string().min(43).max(172).regex(/^[A-Za-z0-9_-]+$/),
}).strict();

export const CollaborationConnectionTicketRequestSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  purpose: z.enum(["events", "terminal"]),
}).strict();

export const CollaborationConnectionTicketResponseSchema = z.object({
  ticket: z.string().min(43).max(256).regex(/^[A-Za-z0-9_-]+$/),
  actorId: CollaborationActorIdSchema,
  expiresAt: z.iso.datetime(),
}).strict();

export const CollaborationTerminalIncarnationSchema = CollaborationResourceIdSchema;
export const CollaborationTerminalConnectionIdSchema = CollaborationResourceIdSchema;

const CollaborationTerminalActionBaseSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
}).strict();

const CollaborationTerminalConnectionActionBaseSchema = CollaborationTerminalActionBaseSchema.extend({
  connectionId: CollaborationTerminalConnectionIdSchema,
}).strict();

const CollaborationTerminalLeaseActionBaseSchema = CollaborationTerminalConnectionActionBaseSchema.extend({
  leaseEpoch: CollaborationRevisionSchema,
}).strict();

export const CollaborationTerminalActionSchema = z.discriminatedUnion("type", [
  CollaborationTerminalConnectionActionBaseSchema.extend({ type: z.literal("acquire") }).strict(),
  CollaborationTerminalLeaseActionBaseSchema.extend({ type: z.literal("release") }).strict(),
  CollaborationTerminalLeaseActionBaseSchema.extend({ type: z.literal("renew") }).strict(),
  CollaborationTerminalConnectionActionBaseSchema.extend({ type: z.literal("takeover") }).strict(),
  CollaborationTerminalLeaseActionBaseSchema.extend({
    type: z.literal("input"),
    data: boundedText(COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT, COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT),
  }).strict(),
  CollaborationTerminalLeaseActionBaseSchema.extend({
    type: z.literal("paste"),
    data: boundedText(COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT, COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT),
  }).strict(),
  CollaborationTerminalLeaseActionBaseSchema.extend({
    type: z.literal("resize"),
    cols: z.number().int().min(1).max(1_000),
    rows: z.number().int().min(1).max(1_000),
  }).strict(),
  CollaborationTerminalActionBaseSchema.extend({ type: z.literal("stop") }).strict(),
]);

export const CollaborationTerminalControllerSchema = z.object({
  actor: CollaborationParticipantSchema,
  leaseEpoch: CollaborationRevisionSchema,
  expiresAt: z.iso.datetime(),
}).strict();

export const CollaborationTerminalSchema = z.object({
  id: CollaborationResourceIdSchema,
  scopeId: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
  executionGeneration: CollaborationRevisionSchema,
  status: z.enum(["active", "exited"]),
  createdBy: CollaborationParticipantSchema,
  controller: CollaborationTerminalControllerSchema.optional(),
  createdAt: z.iso.datetime(),
  exitedAt: z.iso.datetime().optional(),
}).strict();

export const CollaborationTerminalActionResultSchema = z.object({
  terminal: CollaborationTerminalSchema,
  action: z.enum(["acquired", "released", "renewed", "taken_over", "accepted", "stopped"]),
}).strict();

const CollaborationTerminalFrameBaseSchema = z.object({
  version: z.literal(1),
  scopeId: CollaborationIdSchema,
  resourceId: CollaborationResourceIdSchema,
  authorityGeneration: CollaborationRevisionSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
}).strict();

export const CollaborationTerminalFrameSchema = z.discriminatedUnion("type", [
  CollaborationTerminalFrameBaseSchema.extend({
    type: z.literal("terminal.ready"),
    connectionId: CollaborationTerminalConnectionIdSchema,
    sequence: CollaborationRevisionSchema,
    terminal: CollaborationTerminalSchema,
  }).strict(),
  CollaborationTerminalFrameBaseSchema.extend({
    type: z.literal("terminal.output"),
    sequence: CollaborationRevisionSchema,
    data: boundedText(COLLABORATION_TERMINAL_FRAME_BYTE_LIMIT, COLLABORATION_TERMINAL_FRAME_BYTE_LIMIT),
  }).strict(),
  CollaborationTerminalFrameBaseSchema.extend({
    type: z.literal("terminal.state"),
    sequence: CollaborationRevisionSchema,
    terminal: CollaborationTerminalSchema,
  }).strict(),
  CollaborationTerminalFrameBaseSchema.extend({
    type: z.literal("terminal.refresh_required"),
    sequence: CollaborationRevisionSchema,
  }).strict(),
  CollaborationTerminalFrameBaseSchema.extend({
    type: z.literal("terminal.unavailable"),
    code: z.enum(["revoked", "expired", "disabled", "exited", "unavailable"]),
  }).strict(),
]);

export const CollaborationDirectoryEventSchema = z.object({
  eventId: CollaborationIdSchema,
  scopeId: CollaborationIdSchema,
  runtimeId: CollaborationRuntimeIdSchema,
  ownerId: CollaborationActorIdSchema,
  kind: CollaborationScopeKindSchema,
  /** S05: the scope's owning organization so the platform can bind tickets to it; absent only for pre-organization rows. */
  organizationId: CollaborationOrganizationIdSchema.optional(),
  /** S06: `organization` when an active organization-wide grant exists on the home, so the platform can list the share as pending for members. */
  /** `current_membership` is app-only discovery derived directly from fresh organization membership. */
  audience: z.enum(["members", "organization", "current_membership"]).optional(),
  /** Opaque owner-home grant pointer for explicit organization activation; never an authorization claim. */
  organizationGrantId: CollaborationIdSchema.optional(),
  /** Exact app routing metadata plus bounded presentation; owner records and credentials never enter the directory. */
  app: z.object({
    appId: z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/),
    catalogId: CollaborationIdSchema,
    readinessId: CollaborationIdSchema,
    registrationIncarnation: z.string().regex(/^[a-f0-9]{64}$/),
    buildId: z.string().regex(/^[a-f0-9]{64}$/),
    shareRevision: z.number().int().positive(),
    state: z.enum(["active", "needs_recheck", "stopped"]),
    /** Owner manifest display name, bounded; launchers fall back to the slug when absent. */
    name: boundedDisplayText(120, 512).optional(),
    /** Presentation failure never invalidates routing metadata. Bytes are verified server-side. */
    thumbnail: CollaborativeAppThumbnailSchema.optional().catch(undefined),
    /** Accepted for rolling compatibility with the original preview; never resolves external bytes. */
    iconSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).strict().optional(),
  authorityGeneration: z.number().int().positive(),
  metadataRevision: z.number().int().nonnegative(),
  recipients: z.array(z.object({
    actorId: CollaborationActorIdSchema,
    status: z.enum(["invited", "accepted", "revoked"]),
    invitationId: CollaborationIdSchema.optional(),
    /**
     * Opaque owner-home pointer to a pending grant addressed to this one member, so the
     * platform can list it and sign an accept-only ticket for it; never an authorization claim.
     */
    grantId: CollaborationIdSchema.optional(),
  }).strict()).max(8),
  /**
   * A shared project's Chat: the platform routes it to the same home and admits its tickets from
   * the parent project's membership, so it carries no recipients or audience of its own.
   */
  parentScopeId: CollaborationIdSchema.optional(),
  /**
   * Spec 2789 §19 Stop sharing: withdraw every entry of the scope, listed here or not (organization-grant
   * members, audiences past the per-event recipient cap). Carries only revoked recipients and nothing to publish.
   */
  scopeRevoked: z.literal(true).optional(),
}).strict().superRefine((event, context) => {
  if (event.scopeRevoked && (event.audience || event.organizationGrantId || event.parentScopeId || event.app
    || event.recipients.some((recipient) => recipient.status !== "revoked" || recipient.grantId))) {
    context.addIssue({ code: "custom", path: ["scopeRevoked"], message: "A scope-wide revocation publishes nothing" });
  }
  if (event.parentScopeId
    && !(event.kind === "chat" && event.recipients.length === 0 && !event.audience && !event.organizationGrantId
      && event.organizationId !== undefined && event.parentScopeId !== event.scopeId)) {
    context.addIssue({ code: "custom", path: ["parentScopeId"], message: "A project Chat route carries only its parent project" });
  }
  if (event.app && event.kind !== "app") {
    context.addIssue({ code: "custom", path: ["app"], message: "App metadata requires an app scope" });
  }
  if (event.audience === "current_membership"
    && (event.kind !== "app" || !event.app || !event.organizationId || event.organizationGrantId)) {
    context.addIssue({ code: "custom", path: ["audience"], message: "Current membership is exact app discovery without a grant" });
  }
});

const CollaborationEventBaseSchema = z.object({
  version: z.literal(1),
  scopeId: CollaborationIdSchema,
  resourceId: CollaborationResourceIdSchema,
  authorityGeneration: CollaborationRevisionSchema,
}).strict();

export const CollaborationEventFrameSchema = z.discriminatedUnion("type", [
  CollaborationEventBaseSchema.extend({
    type: z.literal("heartbeat"),
    sequence: CollaborationRevisionSchema,
  }).strict(),
  CollaborationEventBaseSchema.extend({
    type: z.literal("ready"),
    sequence: CollaborationRevisionSchema,
  }).strict(),
  CollaborationEventBaseSchema.extend({
    type: z.literal("changed"),
    eventId: CollaborationIdSchema,
    sequence: CollaborationRevisionSchema,
    resourceKind: CollaborationScopeKindSchema,
    revision: CollaborationRevisionSchema,
  }).strict(),
  CollaborationEventBaseSchema.extend({
    type: z.literal("capabilities_changed"),
    sequence: CollaborationRevisionSchema,
  }).strict(),
  CollaborationEventBaseSchema.extend({
    type: z.literal("refresh_required"),
    sequence: CollaborationRevisionSchema,
  }).strict(),
  CollaborationEventBaseSchema.extend({
    type: z.literal("unavailable"),
    code: z.enum(["revoked", "expired", "disabled", "deleted", "unavailable"]),
  }).strict(),
]);

export const CollaborationClientFrameSchema = z.discriminatedUnion("type", [
  z.object({ version: z.literal(1), type: z.literal("heartbeat") }).strict(),
  z.object({
    version: z.literal(1),
    type: z.literal("resume"),
    scopeId: CollaborationIdSchema,
    authorityGeneration: CollaborationRevisionSchema,
    sequence: CollaborationRevisionSchema,
  }).strict(),
]);

export type CollaborationActorProof = z.infer<typeof CollaborationActorProofSchema>;
export type CollaborationApproval = z.infer<typeof CollaborationApprovalSchema>;
export type CollaborationAiRequestAcceptedResponse = z.infer<typeof CollaborationAiRequestAcceptedResponseSchema>;
export type CollaborationAiRequest = z.infer<typeof CollaborationAiRequestSchema>;
export type CollaborationAiRequestState = z.infer<typeof CollaborationAiRequestStateSchema>;
export type CollaborationDeleteCondition = z.infer<typeof CollaborationDeleteConditionSchema>;
export type CollaborationCapabilities = z.infer<typeof CollaborationCapabilitiesSchema>;
export type CollaborationEventFrame = z.infer<typeof CollaborationEventFrameSchema>;
export type CollaborationDiscussionMessage = z.infer<typeof CollaborationDiscussionMessageSchema>;
export type CollaborationDiscussionMessagesResponse = z.infer<typeof CollaborationDiscussionMessagesResponseSchema>;
export type CollaborationDiscussionUserState = z.infer<typeof CollaborationDiscussionUserStateSchema>;
export type CollaborationHumanMessage = z.infer<typeof CollaborationHumanMessageSchema>;
export type CollaborationInvitation = z.infer<typeof CollaborationInvitationSchema>;
export type CollaborationLifecycleRequest = z.infer<typeof CollaborationLifecycleRequestSchema>;
export type CollaborationMember = z.infer<typeof CollaborationMemberSchema>;
export type CollaborationOperation = z.infer<typeof CollaborationOperationSchema>;
export type CollaborationParticipant = z.infer<typeof CollaborationParticipantSchema>;
export type CollaborationProjectConfirmRequest = z.infer<typeof CollaborationProjectConfirmRequestSchema>;
export type CollaborationProjectUnshareRequest = z.infer<typeof CollaborationProjectUnshareRequestSchema>;
export type CollaborationProjectUnshareResponse = z.infer<typeof CollaborationProjectUnshareResponseSchema>;
export type CollaborationProjectInventory = z.infer<typeof CollaborationProjectInventorySchema>;
export type CollaborationProjectInventoryItem = z.infer<typeof CollaborationProjectInventoryItemSchema>;
export type CollaborationProject = z.infer<typeof CollaborationProjectSchema>;
export type CollaborationProjectOverview = z.infer<typeof CollaborationProjectOverviewSchema>;
export type CollaborationProjectMembershipEffect = z.infer<typeof CollaborationProjectMembershipEffectSchema>;
export type CollaborationProjectTransition = z.infer<typeof CollaborationProjectTransitionSchema>;
export type CollaborationRole = z.infer<typeof CollaborationRoleSchema>;
export type CollaborationScope = z.infer<typeof CollaborationScopeSchema>;
export type CollaborationScopeStopRequest = z.infer<typeof CollaborationScopeStopRequestSchema>;
export type CollaborationScopeStopReceipt = z.infer<typeof CollaborationScopeStopReceiptSchema>;
export type CollaborationScopeExport = z.infer<typeof CollaborationScopeExportSchema>;
export type CollaborationTerminal = z.infer<typeof CollaborationTerminalSchema>;
export type CollaborationTerminalAction = z.infer<typeof CollaborationTerminalActionSchema>;
export type CollaborationTerminalActionResult = z.infer<typeof CollaborationTerminalActionResultSchema>;
export type CollaborationTerminalController = z.infer<typeof CollaborationTerminalControllerSchema>;
export type CollaborationTerminalFrame = z.infer<typeof CollaborationTerminalFrameSchema>;
export type CollaborationUserState = z.infer<typeof CollaborationUserStateSchema>;
