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

/**
 * The same target on any mutating Chat request (spec 2798 §3.6): `POST|PUT|PATCH|DELETE /api/chats[/*]`. Optional;
 * a gateway refuses a guarded write whose owner, machine or slot is not its own, before anything is written or run.
 *
 * Encoding: one header carrying base64url (no padding) of the target's JSON. One header keeps the triple atomic, where
 * three headers could arrive partly and would need a "half a target" rule. It reuses the strict schema above as is,
 * and base64url keeps ids header-safe whatever they contain (header values cannot carry CR/LF or non-Latin-1 text).
 */
export const CHAT_EXPECTED_TARGET_HEADER = "x-matrix-expected-target";
/** The largest strict target is ~540 bytes of JSON, ~720 base64url characters. */
export const CHAT_EXPECTED_TARGET_HEADER_MAX_LENGTH = 1024;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export function encodeChatExpectedTargetHeader(target: ChatDefaultsWriteTarget): string {
  const bytes = new TextEncoder().encode(JSON.stringify(ChatDefaultsWriteTargetSchema.parse(target)));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type ChatExpectedTargetHeader =
  | { status: "absent" }
  | { status: "invalid" }
  | { status: "present"; target: ChatDefaultsWriteTarget };

/** Decodes the header value; `invalid` for anything that is not exactly one encoded strict target. */
export function parseChatExpectedTargetHeader(value: string | undefined): ChatExpectedTargetHeader {
  if (value === undefined) return { status: "absent" };
  // A length of 1 mod 4 is never valid base64; ruling it out keeps `atob` from throwing.
  if (value.length > CHAT_EXPECTED_TARGET_HEADER_MAX_LENGTH || !BASE64URL.test(value) || value.length % 4 === 1) {
    return { status: "invalid" };
  }
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
  } catch (error: unknown) {
    // Not UTF-8 (TypeError) or not JSON (SyntaxError): a malformed header, not a failure.
    if (error instanceof SyntaxError || error instanceof TypeError) return { status: "invalid" };
    throw error;
  }
  const parsed = ChatDefaultsWriteTargetSchema.safeParse(json);
  return parsed.success ? { status: "present", target: parsed.data } : { status: "invalid" };
}

export const UpdateChatDefaultRequestSchema = z.object({
  baseRevision: RevisionSchema,
  selection: ChatDefaultSelectionSchema.nullable(),
  /** Optional: unguarded writers (Electron, SDK) omit it. Older gateways' strict schema refuses it outright. */
  expectedTarget: ChatDefaultsWriteTargetSchema.optional(),
}).strict();
export type UpdateChatDefaultRequest = z.infer<typeof UpdateChatDefaultRequestSchema>;
