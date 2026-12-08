import { z } from "zod/v4";
import { CanonicalChatRecordSchema } from "#canonical-chat-api";

/**
 * Master chat scopes (spec 2783 R11). The server keeps exactly one master chat per owner and scope.
 * `computer:` and `project:` refs reuse the canonical reference alphabet so they are safe in SQL and URLs.
 */
const SCOPE_REF = "[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}";
export const ChatMasterScopeSchema = z.string().max(170).regex(new RegExp(`^(?:global|computer:${SCOPE_REF}|project:${SCOPE_REF})$`));
export type ChatMasterScope = z.infer<typeof ChatMasterScopeSchema>;

export const EnsureMasterChatRequestSchema = z.object({ scope: ChatMasterScopeSchema }).strict();
export type EnsureMasterChatRequest = z.infer<typeof EnsureMasterChatRequestSchema>;

export const MasterChatResponseSchema = z.object({
  scope: ChatMasterScopeSchema,
  record: CanonicalChatRecordSchema,
}).strict();
export type MasterChatResponse = z.infer<typeof MasterChatResponseSchema>;

export const MasterChatListResponseSchema = z.object({
  masters: z.array(MasterChatResponseSchema).max(200),
}).strict();
export type MasterChatListResponse = z.infer<typeof MasterChatListResponseSchema>;

/** Title the server gives a master chat it creates. The header copy is derived separately on the client. */
export function masterChatTitle(scope: ChatMasterScope): string {
  if (scope === "global") return "Master chat";
  const [, ref] = splitMasterScope(scope);
  return `Master chat · ${ref}`;
}

export function splitMasterScope(scope: ChatMasterScope): ["global", null] | ["computer" | "project", string] {
  if (scope === "global") return ["global", null];
  const index = scope.indexOf(":");
  return [scope.slice(0, index) as "computer" | "project", scope.slice(index + 1)];
}

/** "Master chat · sees every computer and project" (R11), or one computer / one project. */
export function masterChatHeadline(scope: ChatMasterScope, refLabel?: string): string {
  const [kind, ref] = splitMasterScope(scope);
  if (kind === "global") return "Master chat · sees every computer and project";
  return kind === "computer" ? `Master chat · sees ${refLabel ?? ref}` : `Master chat · sees project ${refLabel ?? ref}`;
}

/**
 * R19: one canonical entry point other workstreams call. `chats.startTask`, `chat.startWithContext`,
 * `chat.send` and `chats.create({intent:"build-app"})` are thin client wrappers over this shape.
 */
export const ChatCreateIntentSchema = z.enum(["chat", "task", "build-app", "context", "review", "store-install"]);
export type ChatCreateIntent = z.infer<typeof ChatCreateIntentSchema>;

const ContextValueSchema = z.union([z.string().max(2_000), z.number().finite(), z.boolean()]);
export const ChatCreateRequestSchema = z.object({
  intent: ChatCreateIntentSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  prompt: z.string().max(8_000).optional(),
  cwd: z.string().min(1).max(1_024).regex(/^[^\0]*$/).optional(),
  computerId: z.string().regex(new RegExp(`^${SCOPE_REF}$`)).optional(),
  projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/).optional(),
  context: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/), ContextValueSchema)
    .refine((value) => Object.keys(value).length <= 32, "Too many context entries").optional(),
  seedSkill: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional(),
}).strict();
export type ChatCreateRequest = z.infer<typeof ChatCreateRequestSchema>;

/** Derived title for `chats.create` when the caller gave none. Pure, so Web, Electron and WS-17 share it. */
export function chatCreateTitle(input: ChatCreateRequest): string {
  if (input.title) return input.title;
  const prompt = input.prompt?.trim().replace(/\s+/g, " ");
  if (prompt) return prompt.length > 60 ? `${prompt.slice(0, 59)}…` : prompt;
  switch (input.intent) {
    case "build-app": return "Build an app";
    case "task": return "New task";
    case "review": return "Review";
    case "store-install": return "Set up an app";
    default: return "New chat";
  }
}

/** The text a newly created chat's composer starts with. Never sent before the user presses Enter. */
export function chatCreatePrefill(input: ChatCreateRequest): string | null {
  const parts: string[] = [];
  if (input.seedSkill) parts.push(`/${input.seedSkill}`);
  if (input.prompt?.trim()) parts.push(input.prompt.trim());
  const text = parts.join(" ");
  const context = Object.entries(input.context ?? {}).map(([key, value]) => `${key}=${String(value)}`).join(" · ");
  const withContext = context ? `${text}${text ? "\n\n" : ""}Context: ${context}` : text;
  return withContext ? withContext : null;
}

/** Where a created chat should open: the caller routes to this computer and folder. */
export function chatCreateTarget(input: ChatCreateRequest): { cwd?: string; computerId?: string } {
  return { ...(input.cwd ? { cwd: input.cwd } : {}), ...(input.computerId ? { computerId: input.computerId } : {}) };
}
