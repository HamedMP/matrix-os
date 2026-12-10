import { z } from "zod/v4";
import type { AppOsOperation } from "#app-os/operations";
import type { AppOsScopeDefinition } from "#app-os/scopes";
import type { PublicApiBinding } from "#public-api/bindings";
import { CanonicalChatAttentionSchema, CanonicalChatIdSchema, CanonicalChatMessageIdSchema, CanonicalChatSchema } from "#canonical-chat";
import { CanonicalChatApiCursorSchema, CanonicalChatImportSourceSchema } from "#canonical-chat-api";
import { canonicalReferenceId } from "#canonical-chat-primitives";
import { IsoTimestampSchema } from "#contract-primitives";

/**
 * WS-5 Chats (spec 2783) as App OS operations: the read slice. Served by the gateway
 * (`packages/gateway/src/chat/operations.ts`) over the same Chat service as `/api/chats`.
 * `chats.read` is a core scope (app-os/scopes.ts), so this domain adds none.
 *
 * Outputs are a public projection of the canonical Chat records: no owner scope, provider
 * binding, model selection, run or tool detail, attachment reference or file path. Output
 * objects keep only their own fields, so parsing a native record with them projects it.
 */
export const SCOPES = {} as const satisfies Record<string, AppOsScopeDefinition>;

const Limit = z.number().int().min(1).max(100);
const ProjectId = canonicalReferenceId(160);

/** One Chat as an outside reader sees it. */
export const PublicChatSchema = z.object({
  id: CanonicalChatIdSchema,
  title: CanonicalChatSchema.shape.title,
  lifecycle: z.enum(["active", "archived"]),
  archivedAt: IsoTimestampSchema.optional(),
  activityAt: IsoTimestampSchema.optional(),
  attention: CanonicalChatAttentionSchema,
  revision: CanonicalChatSchema.shape.revision,
  messageCount: CanonicalChatSchema.shape.messageCount,
  lastMessagePreview: CanonicalChatSchema.shape.lastMessagePreview,
  userState: z.object({ pinned: z.boolean(), muted: z.boolean() }).optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export const PublicChatRecordSchema = z.object({
  chat: PublicChatSchema,
  projectId: ProjectId.optional(),
  readState: z.object({ unread: z.boolean(), markedUnread: z.boolean() }).optional(),
  importSource: CanonicalChatImportSourceSchema.optional(),
});

export const PublicChatListSchema = z.object({
  items: z.array(PublicChatRecordSchema).max(100),
  /** Pass back as `cursor` for the next page; absent on the last page. */
  nextCursor: CanonicalChatApiCursorSchema.optional(),
});

/** The text of one user or assistant message. Tool calls, attachments and system notices are not included. */
export const PublicChatMessageSchema = z.object({
  id: CanonicalChatMessageIdSchema,
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  role: z.enum(["user", "assistant"]),
  text: z.string().min(1).max(128 * 1024),
  createdAt: IsoTimestampSchema,
});

export const PublicChatDetailSchema = z.object({
  record: PublicChatRecordSchema,
  /** Oldest first within the page. */
  messages: z.array(PublicChatMessageSchema).max(100),
  /** Pages to older messages; absent when there are none. */
  nextCursor: CanonicalChatApiCursorSchema.optional(),
});

export const ChatsListInputSchema = z.strictObject({
  limit: Limit.default(50),
  cursor: CanonicalChatApiCursorSchema.optional(),
  lifecycle: z.enum(["active", "archived"]).optional(),
  projectId: ProjectId.optional(),
});

export const ChatsSearchInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(200),
  limit: Limit.default(20),
  cursor: CanonicalChatApiCursorSchema.optional(),
  lifecycle: z.enum(["active", "archived"]).optional(),
  projectId: ProjectId.optional(),
});

export const ChatsGetInputSchema = z.strictObject({
  chatId: CanonicalChatIdSchema,
  limit: Limit.default(50),
  cursor: CanonicalChatApiCursorSchema.optional(),
});

export const OPERATIONS = {
  "chats.list": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.read",
    input: ChatsListInputSchema, output: PublicChatListSchema,
  },
  "chats.search": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.read",
    input: ChatsSearchInputSchema, output: PublicChatListSchema,
  },
  "chats.get": {
    since: 1, kind: "call", target: "gateway", surfaces: "all", scope: "chats.read",
    input: ChatsGetInputSchema, output: PublicChatDetailSchema,
  },
} as const satisfies Record<string, AppOsOperation & { scope: string }>;

const read = ["app", "view", "token"] as const;
export const BINDINGS = {
  "chats.list": { title: "List your Chats", stability: "beta", grantableTo: read, http: true },
  "chats.search": { title: "Search your Chats by title and message text", stability: "beta", grantableTo: read, http: true },
  "chats.get": { title: "Read one Chat", stability: "beta", grantableTo: read, http: true },
} as const satisfies Record<string, PublicApiBinding>;
