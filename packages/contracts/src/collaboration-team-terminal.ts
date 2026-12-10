import { z } from "zod/v4";

import {
  COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT,
  CollaborationActorIdSchema,
  CollaborationIdSchema,
  CollaborationParticipantSchema,
  CollaborationRevisionSchema,
  CollaborationRoleSchema,
  CollaborationTerminalActionSchema,
  CollaborationTerminalConnectionIdSchema,
  CollaborationTerminalIncarnationSchema,
} from "#collaboration";
import { CollaborationAudienceSchema, CollaborationPresetSchema } from "#collaboration-capabilities";
import { boundedDisplayText, boundedText } from "#legacy-contract-primitives";

/**
 * Team terminals (spec 2710): several editors type into one shared terminal
 * without a control lease, and the owner may pause collaborator input.
 * These actions extend the legacy terminal actions; every legacy action
 * keeps its exact shape so released clients are unaffected.
 */
export const CollaborationTeamTerminalInputModeSchema = z.enum(["shared", "owner"]);
export type CollaborationTeamTerminalInputMode = z.infer<typeof CollaborationTeamTerminalInputModeSchema>;

const TeamActionBaseSchema = z.object({
  clientRequestId: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
}).strict();

const TeamInputBaseSchema = TeamActionBaseSchema.extend({
  connectionId: CollaborationTerminalConnectionIdSchema,
  data: boundedText(COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT, COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT).refine((value) => value.length > 0),
}).strict();

export const CollaborationTeamTerminalInputActionSchema = z.discriminatedUnion("type", [
  TeamInputBaseSchema.extend({ type: z.literal("input_shared") }).strict(),
  TeamInputBaseSchema.extend({ type: z.literal("paste_shared") }).strict(),
]);

export const CollaborationTeamTerminalInputModeActionSchema = TeamActionBaseSchema.extend({
  type: z.literal("input_mode"),
  mode: CollaborationTeamTerminalInputModeSchema,
}).strict();

/** Opts this connection into presence frames; released clients never send it, so they never receive them. */
export const CollaborationTeamTerminalPresenceSubscribeActionSchema = TeamActionBaseSchema.extend({
  type: z.literal("presence_subscribe"),
}).strict();

export const CollaborationTeamTerminalRequestControlActionSchema = TeamActionBaseSchema.extend({
  type: z.literal("request_control"),
}).strict();

export const CollaborationTeamTerminalDecideControlActionSchema = TeamActionBaseSchema.extend({
  type: z.literal("decide_control_request"),
  requestId: CollaborationIdSchema,
  decision: z.enum(["dismiss", "hand_back"]),
}).strict();
export type CollaborationTeamTerminalDecideControlAction = z.infer<typeof CollaborationTeamTerminalDecideControlActionSchema>;

export const CollaborationTeamTerminalActionSchema = z.discriminatedUnion("type", [
  ...CollaborationTerminalActionSchema.options,
  ...CollaborationTeamTerminalInputActionSchema.options,
  CollaborationTeamTerminalInputModeActionSchema,
  CollaborationTeamTerminalPresenceSubscribeActionSchema,
  CollaborationTeamTerminalRequestControlActionSchema,
  CollaborationTeamTerminalDecideControlActionSchema,
]);
export type CollaborationTeamTerminalAction = z.infer<typeof CollaborationTeamTerminalActionSchema>;
export type CollaborationTeamTerminalInputAction = z.infer<typeof CollaborationTeamTerminalInputActionSchema>;

export function isTeamTerminalInputAction(action: CollaborationTeamTerminalAction): action is CollaborationTeamTerminalInputAction {
  return action.type === "input_shared" || action.type === "paste_shared";
}

/** Codes a collaborator sees for a refused shared input; the socket stays open. */
export const CollaborationTeamTerminalRejectionCodeSchema = z.enum(["forbidden", "input_paused", "rate_limited"]);
export type CollaborationTeamTerminalRejectionCode = z.infer<typeof CollaborationTeamTerminalRejectionCodeSchema>;

/** Sent only in answer to `input_shared` / `paste_shared`, which only team-terminal clients send. */
export const CollaborationTeamTerminalInputRejectedFrameSchema = z.object({
  version: z.literal(1),
  type: z.literal("terminal.input_rejected"),
  scopeId: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
  clientRequestId: CollaborationIdSchema,
  code: CollaborationTeamTerminalRejectionCodeSchema,
}).strict();
export type CollaborationTeamTerminalInputRejectedFrame = z.infer<typeof CollaborationTeamTerminalInputRejectedFrameSchema>;

export const CollaborationTeamTerminalInputModeResultSchema = z.object({
  scopeId: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
  inputMode: CollaborationTeamTerminalInputModeSchema,
}).strict();

export const CollaborationTeamTerminalRequestControlResultSchema = CollaborationTeamTerminalInputModeResultSchema.extend({
  inputMode: z.literal("owner"),
  requestId: CollaborationIdSchema,
}).strict();

export const CollaborationTeamTerminalControlRequestSchema = z.object({
  id: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
  actorId: CollaborationActorIdSchema,
}).strict();
export type CollaborationTeamTerminalControlRequest = z.infer<typeof CollaborationTeamTerminalControlRequestSchema>;

export const TEAM_TERMINAL_MAX_PARTICIPANTS = 32;
export const TEAM_TERMINAL_MAX_MARKS_SENT = 64;
export const TEAM_TERMINAL_COMPUTER_LABEL_MAX_CHARS = 64;

/** Someone in a team terminal now: content-free and bounded. */
export const CollaborationTeamTerminalParticipantSchema = z.object({
  actorId: CollaborationActorIdSchema,
  displayName: boundedDisplayText(120, 512),
  role: CollaborationRoleSchema,
  /** Open collaborator sockets; the owner's own tab sockets are not counted. */
  connections: z.number().int().min(0).max(8),
  typingAt: z.iso.datetime().optional(),
}).strict();
export type CollaborationTeamTerminalParticipant = z.infer<typeof CollaborationTeamTerminalParticipantSchema>;

/** Who typed: actor, when, where in the output stream, how much, and whether Enter was pressed. Never the keys. */
export const CollaborationTeamTerminalMarkSchema = z.object({
  actorId: CollaborationActorIdSchema,
  at: z.iso.datetime(),
  outputSeq: CollaborationRevisionSchema,
  bytes: z.number().int().min(1).max(COLLABORATION_TERMINAL_INPUT_BYTE_LIMIT),
  enter: z.boolean(),
}).strict();
export type CollaborationTeamTerminalMark = z.infer<typeof CollaborationTeamTerminalMarkSchema>;

export const CollaborationTeamTerminalPresenceStateSchema = z.object({
  inputMode: CollaborationTeamTerminalInputModeSchema,
  participants: z.array(CollaborationTeamTerminalParticipantSchema).max(TEAM_TERMINAL_MAX_PARTICIPANTS),
  marks: z.array(CollaborationTeamTerminalMarkSchema).max(TEAM_TERMINAL_MAX_MARKS_SENT),
}).strict();
export type CollaborationTeamTerminalPresenceState = z.infer<typeof CollaborationTeamTerminalPresenceStateSchema>;

export const CollaborationTeamTerminalPresenceFrameSchema = CollaborationTeamTerminalPresenceStateSchema.extend({
  version: z.literal(1),
  type: z.literal("terminal.presence"),
  scopeId: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
}).strict();
export type CollaborationTeamTerminalPresenceFrame = z.infer<typeof CollaborationTeamTerminalPresenceFrameSchema>;

const CanonicalWorkspaceIdSchema = z.string().regex(/^tws_[a-f0-9]{32}$/);
const CanonicalTabIdSchema = z.string().regex(/^tt_[a-f0-9]{32}$/);

/** Owner feed on `/ws/terminal/events`: one entry per shared tab that someone is watching. */
export const TeamTerminalOwnerEntrySchema = CollaborationTeamTerminalPresenceStateSchema.extend({
  ref: z.object({ workspaceId: CanonicalWorkspaceIdSchema, tabId: CanonicalTabIdSchema }).strict(),
  scopeId: CollaborationIdSchema,
  controlRequest: CollaborationTeamTerminalControlRequestSchema.optional(),
}).strict();
export type TeamTerminalOwnerEntry = z.infer<typeof TeamTerminalOwnerEntrySchema>;

export const TeamTerminalComputerLabelSchema = boundedDisplayText(TEAM_TERMINAL_COMPUTER_LABEL_MAX_CHARS, 256)
  .refine((value) => value.trim().length > 0);

/** Owner-only: the computer name members see under Team ("MacBook" shows as "Nima's MacBook"). */
export const TeamTerminalLabelRequestSchema = z.object({
  computerLabel: TeamTerminalComputerLabelSchema,
}).strict();

/** What a member's Team section shows for one shared terminal, hydrated from the owner's computer. */
export const TeamTerminalProjectionSchema = z.object({
  scopeId: CollaborationIdSchema,
  incarnation: CollaborationTerminalIncarnationSchema,
  terminalName: boundedDisplayText(256, 1024),
  computerLabel: TeamTerminalComputerLabelSchema.optional(),
  owner: CollaborationParticipantSchema,
  role: CollaborationRoleSchema,
  status: z.enum(["active", "exited"]),
  inputMode: CollaborationTeamTerminalInputModeSchema,
  /** Returned only for clients that request control capability discovery. */
  controlRequests: z.literal(true).optional(),
  /** Layer 6: this terminal is one of a whole shared computer's, and this person may open new tabs there. */
  computerShared: z.boolean().optional(),
  canOpenTabs: z.boolean().optional(),
  /** The terminal's own grid; collaborators render at this size because only the owner resizes. */
  size: z.object({ cols: z.number().int().min(1).max(1_000), rows: z.number().int().min(1).max(1_000) }).strict().optional(),
}).strict();
export type TeamTerminalProjection = z.infer<typeof TeamTerminalProjectionSchema>;

export const TEAM_COMPUTER_MAX_GRANTS = 32;
export const TEAM_COMPUTER_MAX_TABS = 64;

/** Spec 2710 layer 6: who a whole shared computer is shared with; every tab on it gets these grants. */
export const TeamComputerGrantSchema = z.object({
  audience: CollaborationAudienceSchema,
  preset: CollaborationPresetSchema,
}).strict();

export const TeamComputerShareRequestSchema = z.object({
  grants: z.array(TeamComputerGrantSchema).min(1).max(TEAM_COMPUTER_MAX_GRANTS),
}).strict();

export const TeamComputerShareSchema = z.object({
  shared: z.boolean(),
  /** A stop started and has not finished: the owner should stop again. */
  stopping: z.boolean().optional(),
  /** Owner only: the people and roles every tab is shared with. */
  grants: z.array(TeamComputerGrantSchema).max(TEAM_COMPUTER_MAX_GRANTS).optional(),
  canOpenTabs: z.boolean(),
}).strict();
export type TeamComputerShare = z.infer<typeof TeamComputerShareSchema>;

export const TeamComputerTabCreatedSchema = z.object({ scopeId: CollaborationIdSchema }).strict();
