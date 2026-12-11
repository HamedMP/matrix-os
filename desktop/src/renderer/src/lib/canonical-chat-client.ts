import { readChatApprovalDiff } from "@matrix-os/client";
import { CHAT_CURRENT_ACTION_HEADER, CanonicalDeleteArchivedChatRequestSchema } from "@matrix-os/contracts";
import { createBrowserPermissionClient, recoverCanonicalChatAdmission, type CanonicalChatClientAdmission, type BrowserPermissionClient } from "@matrix-os/ui";
import { markChatNavigation, chatImportSourceVersionUrl } from "@matrix-os/ui";
import { AgentThreadChatSchema, AgentThreadIdSchema, type AgentThreadChat, CanonicalChatNavigationResponseSchema, CanonicalChatNavigationPageQuerySchema, CanonicalChatNavigationPageResponseSchema, CanonicalSideChatSnapshotSchema, CanonicalSideChatTurnRequestSchema, type CanonicalChatNavigationResponse, type CanonicalChatNavigationPageQuery, type CanonicalChatNavigationPageResponse, type CanonicalSideChatSnapshot, type CanonicalSideChatTurnRequest } from "@matrix-os/contracts";
import { postWithProviderCatalogRecovery } from "../features/chat/provider-catalog-admission";
import { CanonicalUpdateChatReadStateRequestSchema, type CanonicalUpdateChatReadStateRequest } from "@matrix-os/contracts";
import { createChatAgentClient, type ChatAgentClient } from "@matrix-os/ui";
import { CanonicalSubmitChatInputRequestSchema, CanonicalChatInputSubmissionResponseSchema, type CanonicalSubmitChatInputRequest, type CanonicalChatInputSubmissionResponse } from "@matrix-os/contracts";
import { BOT_SLACK_REVIEW_POLICY_ACCEPT, botRoutineOriginReadAccept, botSlackReviewPolicyAgentAccept, chatBotCreationVersionUrl, chatFollowUpSuggestionsUrl, chatMessageVersionUrl, chatReadStateVersionUrl } from "@matrix-os/contracts";
import {
  CANONICAL_CHAT_APPROVAL_DIFF_MAX_BYTES,
  CanonicalAcknowledgeChatCompletionRequestSchema,
  CanonicalCancelChatRunRequestSchema,
  CanonicalCancelQueuedChatTurnRequestSchema,
  CanonicalChatApiCursorSchema,
  CanonicalChatDetailResponseSchema,
  CanonicalChatIdSchema,
  CanonicalChatMessageIdSchema,
  CanonicalChatListResponseSchema,
  CanonicalChatRecordSchema,
  CanonicalChatApprovalSubmissionResponseSchema,
  CanonicalChatRunCancellationResponseSchema,
  CanonicalChatQueueAdmissionResponseSchema,
  CanonicalChatQueueCancellationResponseSchema,
  CanonicalChatQueueReorderResponseSchema,
  CanonicalChatQueueUpdateResponseSchema,
  CanonicalChatQueuedTurnIdSchema,
  CanonicalChatRunSteeringResponseSchema,
  CanonicalChatRunAdmissionResponseSchema,
  CanonicalChatRunIdSchema,
  CanonicalChatTurnAdmissionResponseSchema,
  CanonicalChatTurnIdSchema,
  CanonicalCreateChatRequestSchema,
  CanonicalCreateChatTurnRequestSchema,
  CanonicalQueueChatTurnRequestSchema,
  CanonicalReorderQueuedChatTurnsRequestSchema,
  CanonicalUpdateQueuedChatTurnRequestSchema,
  CanonicalSteerQueuedChatTurnRequestSchema,
  CanonicalSteerChatRunRequestSchema,
  CanonicalSubmitChatApprovalRequestSchema,
  CanonicalRetryChatTurnRequestSchema,
  CanonicalUpdateChatProjectRequestSchema,
  CanonicalUpdateChatLifecycleRequestSchema,
  CanonicalUpdateChatTitleRequestSchema,
  CanonicalUpdateChatUserStateRequestSchema,
  type CanonicalChatDetailResponse,
  type CanonicalChatListResponse,
  type CanonicalChatRecord,
  type CanonicalChatApprovalSubmissionResponse,
  type CanonicalChatRunCancellationResponse,
  type CanonicalChatQueueAdmissionResponse,
  type CanonicalChatQueueCancellationResponse,
  type CanonicalChatQueueReorderResponse,
  type CanonicalChatQueueUpdateResponse,
  type CanonicalChatRunSteeringResponse,
  type CanonicalChatRunAdmissionResponse,
  type CanonicalChatTurnAdmissionResponse,
  type CanonicalCancelChatRunRequest,
  type CanonicalCreateChatRequest,
  type CanonicalCreateChatTurnRequest,
  type CanonicalQueueChatTurnRequest,
  type CanonicalCancelQueuedChatTurnRequest,
  type CanonicalReorderQueuedChatTurnsRequest,
  type CanonicalUpdateQueuedChatTurnRequest,
  type CanonicalSteerQueuedChatTurnRequest,
  type CanonicalSteerChatRunRequest,
  type CanonicalSubmitChatApprovalRequest,
  type CanonicalRetryChatTurnRequest,
  type CanonicalUpdateChatProjectRequest,
  type CanonicalUpdateChatLifecycleRequest,
  type CanonicalUpdateChatTitleRequest,
  type CanonicalUpdateChatUserStateRequest,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
export { createSharedCanonicalChatEventSource as createCanonicalChatEventSource } from "@matrix-os/ui";
export type {
  CanonicalChatEventConnectionState,
  CanonicalChatEventConsumer,
  CanonicalChatEventSource,
  CanonicalChatInvalidation,
} from "@matrix-os/ui";
import type { ApiClient } from "./api";
import type { DesktopRequestSession } from "../../../shared/request-session";
import { AppError } from "../../../shared/app-error";
import {
  trackDesktopEvent,
  type DesktopAnalyticsDetail,
} from "./desktop-analytics";
import {
  desktopChatModelProvider,
  type CanonicalChatResponseAnalytics,
} from "./canonical-chat-analytics";

export type { CanonicalChatResponseAnalytics } from "./canonical-chat-analytics";

const CanonicalChatListInputSchema = z.object({
  unreadOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  lifecycle: z.enum(["active", "archived"]).optional(),
  projectId: CanonicalCreateChatRequestSchema.shape.projectId.nullable().optional(),
  cursor: CanonicalChatApiCursorSchema.optional(),
}).strict();

const CanonicalChatSearchInputSchema = z.object({
  limit: z.number().int().min(1).max(100).optional(),
  projectId: CanonicalCreateChatRequestSchema.shape.projectId.nullable().optional(),
  lifecycle: z.enum(["active", "archived"]).optional(),
  cursor: CanonicalChatApiCursorSchema.optional(),
}).strict();

const CanonicalChatDetailInputSchema = z.object({
  limit: z.number().int().min(1).max(200).optional(),
  cursor: CanonicalChatApiCursorSchema.optional(),
}).strict();

const CredentialOccurrenceIdSchema = z.string().regex(/^cred_[a-f0-9]{32}$/);
const ChatCredentialOccurrenceSchema = z.object({
  id: CredentialOccurrenceIdSchema,
  messageId: CanonicalChatMessageIdSchema,
  offset: z.number().int().nonnegative().max(1_000_000),
  length: z.number().int().min(1).max(64),
  revealed: z.boolean(),
}).strict();
const ChatCredentialOccurrencesResponseSchema = z.object({
  occurrences: z.array(ChatCredentialOccurrenceSchema).max(1_024),
}).strict();
const RevealedChatCredentialResponseSchema = z.object({
  id: CredentialOccurrenceIdSchema,
  value: z.string().min(1).max(2_048).refine((value) => new TextEncoder().encode(value).byteLength <= 2_048),
  revealed: z.literal(true),
}).strict();
const HiddenChatCredentialResponseSchema = z.object({
  id: CredentialOccurrenceIdSchema,
  revealed: z.literal(false),
}).strict();

export type ChatCredentialOccurrence = z.infer<typeof ChatCredentialOccurrenceSchema>;

export interface CanonicalChatClient {
  readApprovalDiff?: import("@matrix-os/client").ReadChatApprovalDiff;
  agents?: ChatAgentClient;
  browserPermissions?: BrowserPermissionClient;
  navigation?(): Promise<CanonicalChatNavigationResponse>;
  /** The canonical Chat that owns a coding-agent thread; null when none does (or the runtime predates the lookup). */
  chatForAgentThread?(threadId: string): Promise<AgentThreadChat | null>;
  navigationPage(input: CanonicalChatNavigationPageQuery): Promise<CanonicalChatNavigationPageResponse>;
  list(input?: z.input<typeof CanonicalChatListInputSchema>): Promise<CanonicalChatListResponse>;
  search(
    query: string,
    input?: z.input<typeof CanonicalChatSearchInputSchema>,
  ): Promise<CanonicalChatListResponse>;
  create(input: CanonicalCreateChatRequest): Promise<CanonicalChatRecord>;
  updateProject(chatId: string, input: CanonicalUpdateChatProjectRequest): Promise<CanonicalChatRecord>;
  updateLifecycle(chatId: string, input: CanonicalUpdateChatLifecycleRequest): Promise<CanonicalChatRecord>;
  archiveProjectChats(projectId: string): Promise<{ archivedIds: string[]; archived: Array<{ chatId: string; revision: number }>; skippedIds: string[]; archivedCount: number; skippedCount: number }>;
  getSideChat(chatId: string): Promise<CanonicalSideChatSnapshot>;
  createSideChat(chatId: string): Promise<CanonicalSideChatSnapshot>;
  askSideChat(chatId: string, input: CanonicalSideChatTurnRequest): Promise<CanonicalSideChatSnapshot>;
  updateTitle(chatId: string, input: CanonicalUpdateChatTitleRequest): Promise<CanonicalChatRecord>;
  updateReadState(chatId: string, input: CanonicalUpdateChatReadStateRequest): Promise<CanonicalChatRecord>;
  updateUserState(chatId: string, input: CanonicalUpdateChatUserStateRequest): Promise<CanonicalChatRecord>;
  acknowledgeCompletion(
    chatId: string,
    runId: string,
    analytics?: CanonicalChatResponseAnalytics,
  ): Promise<CanonicalChatRecord>;
  delete(chatId: string, clientRequestId: string, archivedRevision?: number): Promise<{ chatId: string; deletedAt: string }>;
  getDetail(
    chatId: string,
    input?: z.input<typeof CanonicalChatDetailInputSchema>,
    includeSetupProposals?: boolean,
  ): Promise<CanonicalChatDetailResponse>;
  getCredentialOccurrences(chatId: string, messageIds: readonly string[]): Promise<ChatCredentialOccurrence[]>;
  revealCredential(chatId: string, occurrenceId: string): Promise<string>;
  getRevealedCredential(chatId: string, occurrenceId: string): Promise<string>;
  hideCredential(chatId: string, occurrenceId: string): Promise<void>;
  admitTurn(
    chatId: string,
    input: CanonicalCreateChatTurnRequest,
    analytics?: { chatScope: "global" | "project" },
  ): Promise<CanonicalChatClientAdmission>;
  queueTurn(chatId: string, input: CanonicalQueueChatTurnRequest): Promise<CanonicalChatQueueAdmissionResponse>;
  steerRun(
    chatId: string,
    runId: string,
    input: CanonicalSteerChatRunRequest,
  ): Promise<CanonicalChatRunSteeringResponse>;
  steerQueuedTurn(
    chatId: string,
    runId: string,
    queuedTurnId: string,
    input: CanonicalSteerQueuedChatTurnRequest,
  ): Promise<CanonicalChatRunSteeringResponse>;
  updateQueuedTurn(
    chatId: string,
    queuedTurnId: string,
    input: CanonicalUpdateQueuedChatTurnRequest,
  ): Promise<CanonicalChatQueueUpdateResponse>;
  cancelQueuedTurn(
    chatId: string,
    queuedTurnId: string,
    input: CanonicalCancelQueuedChatTurnRequest,
  ): Promise<CanonicalChatQueueCancellationResponse>;
  reorderQueuedTurns(
    chatId: string,
    input: CanonicalReorderQueuedChatTurnsRequest,
  ): Promise<CanonicalChatQueueReorderResponse>;
  cancelRun(
    chatId: string,
    runId: string,
    input: CanonicalCancelChatRunRequest,
  ): Promise<CanonicalChatRunCancellationResponse>;
  submitInput(chatId: string, runId: string, requestId: string, input: CanonicalSubmitChatInputRequest): Promise<CanonicalChatInputSubmissionResponse>;
  submitApproval(
    chatId: string,
    runId: string,
    approvalId: string,
    input: CanonicalSubmitChatApprovalRequest,
  ): Promise<CanonicalChatApprovalSubmissionResponse>;
  retryTurn(
    chatId: string,
    turnId: string,
    input: CanonicalRetryChatTurnRequest,
  ): Promise<CanonicalChatRunAdmissionResponse>;
}

function withQuery(path: string, values: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/** The same bounded navigation snapshot used by Chat and the Agents source filters. */
export async function readDesktopChatNavigation(api: Pick<ApiClient, "get">, signal?: AbortSignal): Promise<CanonicalChatNavigationResponse> {
  markChatNavigation("request");
  return CanonicalChatNavigationResponseSchema.parse(await api.get("/api/chat-navigation?version=1&limit=100", {
    maxBytes: 2 * 1024 * 1024, headers: { "X-Matrix-Chat-Import-Source": "1", "X-Matrix-Chat-Last-Reply": "1", "X-Matrix-Chat-Failure": "1", [CHAT_CURRENT_ACTION_HEADER]: "1" }, ...(signal ? { signal } : {}),
  }));
}

export function createCanonicalChatClient(
  transport: Pick<ApiClient, "get" | "post" | "patch" | "delete"> & Partial<Pick<ApiClient, "forSession">>,
  options: {
    trackEvent?: (detail: DesktopAnalyticsDetail) => unknown;
    sideChatSession?: DesktopRequestSession;
    followUpSuggestions?: boolean;
  } = {},
): CanonicalChatClient {
  const api: Pick<ApiClient, "get" | "post" | "patch" | "delete"> = {
    get: (path, ...args) => transport.get(chatImportSourceVersionUrl(chatReadStateVersionUrl(path)), ...args),
    post: (path, body, requestOptions) => postWithProviderCatalogRecovery(transport, chatImportSourceVersionUrl(chatReadStateVersionUrl(path)), body, requestOptions),
    patch: (path, ...args) => transport.patch(chatImportSourceVersionUrl(chatReadStateVersionUrl(path)), ...args),
    delete: (path, ...args) => transport.delete(chatImportSourceVersionUrl(chatReadStateVersionUrl(path)), ...args),
  };
  const trackEvent = options.trackEvent ?? trackDesktopEvent;
  const sideTransport = options.sideChatSession ? transport.forSession?.(options.sideChatSession) : undefined;
  const readApprovalDiff: CanonicalChatClient["readApprovalDiff"] = sideTransport ? (ref, signal) => readChatApprovalDiff(
    (path, active) => sideTransport.get(path, { signal: active, maxBytes: CANONICAL_CHAT_APPROVAL_DIFF_MAX_BYTES }), ref, signal) : undefined;
  const sideRequest = (path: string, body?: unknown, timeoutMs?: number): Promise<unknown> => {
    if (!sideTransport) throw new AppError("unauthorized");
    const versioned = chatImportSourceVersionUrl(chatReadStateVersionUrl(path));
    return body === undefined ? sideTransport.get(versioned) : sideTransport.post(versioned, body, timeoutMs ? { timeoutMs } : undefined);
  };
  const client: CanonicalChatClient = {
    readApprovalDiff,
    browserPermissions: createBrowserPermissionClient((path, method, body) => method === "GET" ? transport.get(path) : transport.delete(path, body)),
    agents: createChatAgentClient((path, method, body, requestOptions) => {
      const accept = botRoutineOriginReadAccept(path, method) ?? botSlackReviewPolicyAgentAccept(path, method);
      const options = accept ? { ...requestOptions, headers: { Accept: accept } } : requestOptions;
      if (method === "DELETE") return body === undefined ? transport.delete(path) : transport.delete(path, body);
      return method === "GET" ? options ? transport.get(path, options) : transport.get(path)
        : method === "POST" ? options ? transport.post(path, body, options) : transport.post(path, body)
          : options ? transport.patch(path, body, options) : transport.patch(path, body);
    }, {
      create: input => client.create(input),
      detail: id => client.getDetail(id, { limit: 200 }, true),
      admitTurn: (id, input) => client.admitTurn(id, input),
      cancelRun: (id, runId, clientRequestId) => client.cancelRun(id, runId, { clientRequestId }),
    }),
    navigation: () => readDesktopChatNavigation(transport),
    async navigationPage(input) {
      const query = CanonicalChatNavigationPageQuerySchema.parse(input);
      return CanonicalChatNavigationPageResponseSchema.parse(await transport.get(withQuery("/api/chat-navigation/page", {
        group: query.group, projectId: query.projectId, limit: query.limit, cursor: query.cursor,
      }), { headers: { [CHAT_CURRENT_ACTION_HEADER]: "1" } }));
    },
    async chatForAgentThread(threadId) {
      const id = AgentThreadIdSchema.parse(threadId);
      try {
        return AgentThreadChatSchema.parse(await transport.get(`/api/chats/by-agent-thread/${encodeURIComponent(id)}`, { cache: "no-store" }));
      } catch (error: unknown) {
        if (error instanceof AppError && error.category === "notFound") return null;
        throw error;
      }
    },
    async list(input = {}) {
      markChatNavigation("legacy-request");
      const parsed = CanonicalChatListInputSchema.parse(input);
      const response = await api.get(withQuery("/api/chats", {
        unread: parsed.unreadOnly === undefined ? undefined : String(parsed.unreadOnly),
        limit: parsed.limit,
        lifecycle: parsed.lifecycle,
        projectId: parsed.projectId ?? undefined,
        scope: parsed.projectId === null ? "global" : undefined,
        cursor: parsed.cursor,
      }));
      return CanonicalChatListResponseSchema.parse(response);
    },

    async search(query, input = {}) {
      const parsedQuery = z.string().trim().min(1).max(200).parse(query);
      const parsed = CanonicalChatSearchInputSchema.parse(input);
      const response = await api.get(withQuery("/api/chats/search", {
        query: parsedQuery,
        limit: parsed.limit,
        projectId: parsed.projectId ?? undefined,
        scope: parsed.projectId === null ? "global" : undefined,
        lifecycle: parsed.lifecycle,
        cursor: parsed.cursor,
      }));
      return CanonicalChatListResponseSchema.parse(response);
    },

    async create(input) {
      const parsed = CanonicalCreateChatRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await api.post("/api/chats", parsed));
    },

    async updateProject(chatId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const request = CanonicalUpdateChatProjectRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await api.patch(
        `/api/chats/${encodeURIComponent(parsedChatId)}/project`,
        request,
      ));
    },

    async updateLifecycle(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalUpdateChatLifecycleRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await api.patch(`/api/chats/${encodeURIComponent(id)}/lifecycle`, body));
    },

    async archiveProjectChats(projectId) {
      const id = CanonicalCreateChatRequestSchema.shape.projectId.unwrap().parse(projectId);
      return z.object({
        archivedIds: z.array(CanonicalChatIdSchema).max(10000),
        archived: z.array(z.object({ chatId: CanonicalChatIdSchema, revision: z.number().int().nonnegative() }).strict()).max(10000),
        skippedIds: z.array(CanonicalChatIdSchema).max(10000),
        archivedCount: z.number().int().nonnegative(), skippedCount: z.number().int().nonnegative(),
      }).strict().parse(await api.post(`/api/projects/${encodeURIComponent(id)}/chats/archive`, {}));
    },
    async getSideChat(chatId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      return CanonicalSideChatSnapshotSchema.parse(await sideRequest(`/api/chats/${encodeURIComponent(id)}/side-chat`));
    },
    async createSideChat(chatId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      return CanonicalSideChatSnapshotSchema.parse(await sideRequest(`/api/chats/${encodeURIComponent(id)}/side-chat`, {}));
    },
    async askSideChat(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalSideChatTurnRequestSchema.parse(input);
      return CanonicalSideChatSnapshotSchema.parse(await sideRequest(`/api/chats/${encodeURIComponent(id)}/side-chat/turns`, body, 100_000));
    },

    async updateTitle(chatId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const request = CanonicalUpdateChatTitleRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await api.patch(
        `/api/chats/${encodeURIComponent(parsedChatId)}/title`,
        request,
      ));
    },

    async updateReadState(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalUpdateChatReadStateRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await api.patch(`/api/chats/${encodeURIComponent(id)}/read-state`, body));
    },
    async updateUserState(chatId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const request = CanonicalUpdateChatUserStateRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await api.patch(
        `/api/chats/${encodeURIComponent(parsedChatId)}/user-state`,
        request,
      ));
    },

    async acknowledgeCompletion(chatId, runId, analytics) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const request = CanonicalAcknowledgeChatCompletionRequestSchema.parse({});
      const response = CanonicalChatRecordSchema.parse(await api.post(
        `/api/chats/${encodeURIComponent(parsedChatId)}/runs/${encodeURIComponent(parsedRunId)}/acknowledge`,
        request,
      ));
      if (analytics) {
        trackEvent({
          name: "desktop_chat_response_completed",
          chatScope: analytics.chatScope,
          harness: analytics.harness,
          modelProvider: desktopChatModelProvider(analytics.model, analytics.harness),
          model: analytics.model,
          responseCharacterCount: analytics.responseCharacterCount,
        });
      }
      return response;
    },

    async delete(chatId, clientRequestId, archivedRevision) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const requestId = z.string().trim().min(1).max(128).parse(clientRequestId);
      const condition = archivedRevision === undefined ? undefined : CanonicalDeleteArchivedChatRequestSchema.parse({ clientRequestId, baseRevision: archivedRevision });
      return api.delete(withQuery(`/api/chats/${encodeURIComponent(parsedChatId)}${condition ? "/archived" : ""}`, {
        clientRequestId: requestId,
        ...(condition ? { baseRevision: condition.baseRevision } : {}),
      }));
    },

    async getDetail(chatId, input = {}, includeSetupProposals) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsed = CanonicalChatDetailInputSchema.parse(input);
      const path = withQuery(`/api/chats/${encodeURIComponent(parsedChatId)}`, { limit: parsed.limit, cursor: parsed.cursor });
      const followUpPath = chatFollowUpSuggestionsUrl(path, options.followUpSuggestions === true);
      const responsePath = chatMessageVersionUrl(includeSetupProposals ? chatBotCreationVersionUrl(followUpPath) : followUpPath, true);
      const response = includeSetupProposals ? await api.get(responsePath, { headers: { Accept: BOT_SLACK_REVIEW_POLICY_ACCEPT } }) : await api.get(responsePath);
      return CanonicalChatDetailResponseSchema.parse(response);
    },

    async getCredentialOccurrences(chatId, messageIds) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const ids = z.array(CanonicalChatMessageIdSchema).min(1).max(64).parse(messageIds);
      const result = ChatCredentialOccurrencesResponseSchema.parse(await transport.get(
        withQuery(`/api/chats/${encodeURIComponent(id)}/credentials`, { messageIds: ids.join(",") }),
        { maxBytes: 256 * 1_024 },
      ));
      const allowed = new Set(ids);
      if (result.occurrences.some((occurrence) => !allowed.has(occurrence.messageId))) {
        throw new Error("InvalidCredentialMetadata");
      }
      return result.occurrences;
    },

    async revealCredential(chatId, occurrenceId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const occurrence = CredentialOccurrenceIdSchema.parse(occurrenceId);
      const result = RevealedChatCredentialResponseSchema.parse(await transport.post(
        `/api/chats/${encodeURIComponent(id)}/credentials/${encodeURIComponent(occurrence)}/reveal`, {},
        { maxBytes: 16 * 1_024 },
      ));
      if (result.id !== occurrence) throw new Error("InvalidCredentialResponse");
      return result.value;
    },

    async getRevealedCredential(chatId, occurrenceId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const occurrence = CredentialOccurrenceIdSchema.parse(occurrenceId);
      const result = RevealedChatCredentialResponseSchema.parse(await transport.get(
        `/api/chats/${encodeURIComponent(id)}/credentials/${encodeURIComponent(occurrence)}/value`,
        { maxBytes: 16 * 1_024 },
      ));
      if (result.id !== occurrence) throw new Error("InvalidCredentialResponse");
      return result.value;
    },

    async hideCredential(chatId, occurrenceId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const occurrence = CredentialOccurrenceIdSchema.parse(occurrenceId);
      const result = HiddenChatCredentialResponseSchema.parse(await transport.post(
        `/api/chats/${encodeURIComponent(id)}/credentials/${encodeURIComponent(occurrence)}/hide`, {},
        { maxBytes: 16 * 1_024 },
      ));
      if (result.id !== occurrence) throw new Error("InvalidCredentialResponse");
    },

    async admitTurn(chatId, input, analytics) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const request = CanonicalCreateChatTurnRequestSchema.parse(input);
      const responsePath = (path: string) => chatMessageVersionUrl(request.botCreation ? chatBotCreationVersionUrl(path) : path, true);
      const hasAttachments = request.parts.some((part) => (
        part.type === "attachment_reference" || part.type === "resource_reference"
      ));
      if (analytics) {
        trackEvent({
          name: "desktop_chat_message_send_attempted",
          chatScope: analytics.chatScope,
          hasAttachments,
        });
      }
      try {
        const response = await (async () => {
          try {
            return CanonicalChatTurnAdmissionResponseSchema.parse(await api.post(
              responsePath(chatFollowUpSuggestionsUrl(`/api/chats/${encodeURIComponent(parsedChatId)}/turns`, options.followUpSuggestions === true)), request,
              // Fresh funded observation has a 14s deadline; allow bounded transport margin.
              { timeoutMs: 30_000 },
            ));
          } catch (error: unknown) {
            const ambiguous = error instanceof AppError && (error.category === "offline" || error.category === "timeout"
              || (error.category === "server" && error.httpStatus !== undefined && error.httpStatus >= 500));
            if (ambiguous) {
              const recovered = await recoverCanonicalChatAdmission(parsedChatId, request,
                requestHash => api.get(responsePath(`/api/chats/${encodeURIComponent(parsedChatId)}/turn-admissions/${encodeURIComponent(request.clientRequestId)}?requestHash=${requestHash}`)),
                () => api.get(responsePath(`/api/chats/${encodeURIComponent(parsedChatId)}?limit=200`)));
              if (recovered) return recovered;
            }
            throw error;
          }
        })();
        if (analytics) {
          trackEvent({
            name: "desktop_chat_message_send_succeeded",
            chatScope: analytics.chatScope,
            hasAttachments,
            harness: response.run.driverKind,
            modelProvider: desktopChatModelProvider(response.run.selection.model, response.run.driverKind),
            model: response.run.selection.model,
          });
        }
        return response;
      } catch (error: unknown) {
        if (analytics) {
          const failureKind = error instanceof AppError
            ? error.category === "offline" || error.category === "timeout"
              ? "network"
              : error.category === "unauthorized" || error.category === "notFound"
                ? "client"
                : "server"
            : "unknown";
          trackEvent({
            name: "desktop_chat_message_send_failed",
            chatScope: analytics.chatScope,
            hasAttachments,
            failureKind,
          });
        }
        throw error;
      }
    },

    async queueTurn(chatId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const request = CanonicalQueueChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueAdmissionResponseSchema.parse(await api.post(
        `/api/chats/${encodeURIComponent(parsedChatId)}/queued-turns`,
        request,
      ));
    },

    async steerRun(chatId, runId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const request = CanonicalSteerChatRunRequestSchema.parse(input);
      return CanonicalChatRunSteeringResponseSchema.parse(await api.post(
        chatMessageVersionUrl(`/api/chats/${encodeURIComponent(parsedChatId)}/runs/${encodeURIComponent(parsedRunId)}/steer`, true),
        request,
      ));
    },

    async steerQueuedTurn(chatId, runId, queuedTurnId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const parsedQueuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(queuedTurnId);
      const request = CanonicalSteerQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatRunSteeringResponseSchema.parse(await api.post(
        chatMessageVersionUrl(`/api/chats/${encodeURIComponent(parsedChatId)}/runs/${encodeURIComponent(parsedRunId)}/queued-turns/${encodeURIComponent(parsedQueuedTurnId)}/steer`, true),
        request,
      ));
    },

    async updateQueuedTurn(chatId, queuedTurnId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedQueuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(queuedTurnId);
      const request = CanonicalUpdateQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueUpdateResponseSchema.parse(await api.patch(
        `/api/chats/${encodeURIComponent(parsedChatId)}/queued-turns/${encodeURIComponent(parsedQueuedTurnId)}`,
        request,
      ));
    },

    async cancelQueuedTurn(chatId, queuedTurnId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedQueuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(queuedTurnId);
      const request = CanonicalCancelQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueCancellationResponseSchema.parse(await api.delete(
        `/api/chats/${encodeURIComponent(parsedChatId)}/queued-turns/${encodeURIComponent(parsedQueuedTurnId)}`,
        request,
      ));
    },

    async reorderQueuedTurns(chatId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const request = CanonicalReorderQueuedChatTurnsRequestSchema.parse(input);
      return CanonicalChatQueueReorderResponseSchema.parse(await api.patch(
        `/api/chats/${encodeURIComponent(parsedChatId)}/queued-turns/order`,
        request,
      ));
    },

    async cancelRun(chatId, runId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const request = CanonicalCancelChatRunRequestSchema.parse(input);
      return CanonicalChatRunCancellationResponseSchema.parse(await api.post(
        `/api/chats/${encodeURIComponent(parsedChatId)}/runs/${encodeURIComponent(parsedRunId)}/cancel`,
        request,
      ));
    },

    async submitInput(chatId, runId, requestId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const parsedRequestId = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/).parse(requestId);
      return CanonicalChatInputSubmissionResponseSchema.parse(await api.post(
        `/api/chats/${encodeURIComponent(parsedChatId)}/runs/${encodeURIComponent(parsedRunId)}/inputs/${encodeURIComponent(parsedRequestId)}`,
        CanonicalSubmitChatInputRequestSchema.parse(input),
      ));
    },

    async submitApproval(chatId, runId, approvalId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const parsedApprovalId = z.string().trim().min(1).max(128)
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/)
        .parse(approvalId);
      const request = CanonicalSubmitChatApprovalRequestSchema.parse(input);
      return CanonicalChatApprovalSubmissionResponseSchema.parse(await api.post(
        `/api/chats/${encodeURIComponent(parsedChatId)}/runs/${encodeURIComponent(parsedRunId)}/approvals/${encodeURIComponent(parsedApprovalId)}`,
        request,
      ));
    },

    async retryTurn(chatId, turnId, input) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedTurnId = CanonicalChatTurnIdSchema.parse(turnId);
      const request = CanonicalRetryChatTurnRequestSchema.parse(input);
      return CanonicalChatRunAdmissionResponseSchema.parse(await api.post(
        `/api/chats/${encodeURIComponent(parsedChatId)}/turns/${encodeURIComponent(parsedTurnId)}/runs`,
        request,
      ));
    },
  };
  return client;
}
