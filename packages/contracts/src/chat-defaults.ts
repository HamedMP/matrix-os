import { z } from "zod/v4";
import { CanonicalChatModelSelectionSchema } from "#canonical-chat";
import { canonicalReferenceId } from "#canonical-chat-primitives";

/**
 * Owner-scoped Chat defaults (Studio v2 WS-5, swarm decision D61). One record per owner, shared by Web and Electron.
 * Defaults apply to new Chats only: an existing Chat keeps its own saved selection and is never rebound.
 */

/** Project entries one owner may hold. Recalled entries are evicted oldest first; Settings entries never are. */
export const CHAT_DEFAULTS_MAX_PROJECTS = 500;

/** The canonical Chat model selection plus the composer modes a new Chat starts with. */
export const ChatDefaultSelectionSchema = CanonicalChatModelSelectionSchema.safeExtend({
  interactionMode: canonicalReferenceId(80).optional(),
  permissionMode: canonicalReferenceId(80).optional(),
});
export type ChatDefaultSelection = z.infer<typeof ChatDefaultSelectionSchema>;

/** Matches a Chat's `projectId`. */
export const ChatDefaultsProjectIdSchema = canonicalReferenceId(160);

/** `setting`: chosen in Settings. `recall`: the selection of the project's most recent new Chat. */
export const ChatProjectDefaultSourceSchema = z.enum(["setting", "recall"]);
export type ChatProjectDefaultSource = z.infer<typeof ChatProjectDefaultSourceSchema>;

export const ChatProjectDefaultSchema = z.object({
  selection: ChatDefaultSelectionSchema,
  source: ChatProjectDefaultSourceSchema,
}).strict();
export type ChatProjectDefault = z.infer<typeof ChatProjectDefaultSchema>;

const RevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** `GET /api/chat/defaults`. An owner with no record reads revision 0 and no defaults. */
export const ChatDefaultsSchema = z.object({
  revision: RevisionSchema,
  newChat: ChatDefaultSelectionSchema.nullable(),
  projects: z.record(ChatDefaultsProjectIdSchema, ChatProjectDefaultSchema)
    .refine((projects) => Object.keys(projects).length <= CHAT_DEFAULTS_MAX_PROJECTS, { message: "Too many project defaults" }),
}).strict();
export type ChatDefaults = z.infer<typeof ChatDefaultsSchema>;

/**
 * `PUT /api/chat/defaults/new-chat` and `PUT /api/chat/defaults/projects/:projectId`. `null` clears the default.
 * A stale `baseRevision` is refused with 409 and the current revision.
 */
/**
 * A guarded write's target (WS-15 hosted Settings): the owner and the physical computer (`runtime.machineId` and
 * `runtime.runtimeSlot` from that computer's system info) the write is meant for. The gateway refuses it unless the
 * authenticated owner and its own machine and slot match, before anything is written.
 */
export const ChatDefaultsWriteTargetSchema = z.object({
  ownerId: z.string().min(1).max(200),
  machineId: z.string().min(1).max(200),
  runtimeSlot: z.string().min(1).max(64),
}).strict();
export type ChatDefaultsWriteTarget = z.infer<typeof ChatDefaultsWriteTargetSchema>;

export const UpdateChatDefaultRequestSchema = z.object({
  baseRevision: RevisionSchema,
  selection: ChatDefaultSelectionSchema.nullable(),
  /** Optional: unguarded writers (Electron, SDK) omit it. Older gateways' strict schema refuses it outright. */
  expectedTarget: ChatDefaultsWriteTargetSchema.optional(),
}).strict();
export type UpdateChatDefaultRequest = z.infer<typeof UpdateChatDefaultRequestSchema>;
