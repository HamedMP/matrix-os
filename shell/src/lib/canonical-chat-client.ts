import { readChatApprovalDiff } from "@matrix-os/client";
import { CanonicalDeleteArchivedChatRequestSchema } from "@matrix-os/contracts";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { isDirectChatAttachmentReference } from "./web-chat-binding-request";
import { randomUUID } from "@matrix-os/ui/random-uuid";
import { isRoutineOriginPath, createBrowserPermissionClient, recoverCanonicalChatAdmission, type CanonicalChatClientAdmission, type BrowserPermissionClient } from "@matrix-os/ui";
import type { CanonicalSubmitChatApprovalRequest } from "@matrix-os/contracts";
import { markChatNavigation, chatImportSourceVersionUrl } from "@matrix-os/ui";
import { MAX_AGENT_ATTACHMENT_BYTES, CanonicalChatNavigationResponseSchema, CanonicalChatNavigationPageQuerySchema, CanonicalChatNavigationPageResponseSchema, CanonicalSideChatSnapshotSchema, CanonicalSideChatTurnRequestSchema, canonicalAssistantOutputMessages, type CanonicalChatNavigationResponse, type CanonicalChatNavigationPageQuery, type CanonicalChatNavigationPageResponse, type CanonicalSideChatSnapshot, type CanonicalSideChatTurnRequest } from "@matrix-os/contracts";
import { CanonicalUpdateChatReadStateRequestSchema, type CanonicalUpdateChatReadStateRequest } from "@matrix-os/contracts";
import { createChatAgentClient, filePreviewContentUrl, type ChatAgentClient } from "@matrix-os/ui";
import { BOT_SLACK_REVIEW_POLICY_ACCEPT, botRoutineOriginReadAccept, botSlackReviewPolicyAgentAccept, chatBotCreationVersionUrl, chatFollowUpSuggestionsUrl, chatEventVersionUrl, chatFundingVersionUrl, chatMessageVersionUrl, chatReadStateVersionUrl } from "@matrix-os/contracts";
import {
  CanonicalChatQueueUpdateResponseSchema, CanonicalUpdateQueuedChatTurnRequestSchema,
  type CanonicalChatQueueUpdateResponse, type CanonicalUpdateQueuedChatTurnRequest,
  CanonicalChatQueueAdmissionResponseSchema, CanonicalChatQueueCancellationResponseSchema,
  CanonicalQueueChatTurnRequestSchema, CanonicalCancelQueuedChatTurnRequestSchema, CanonicalChatQueuedTurnIdSchema,
  type CanonicalChatQueueAdmissionResponse, type CanonicalChatQueueCancellationResponse, type CanonicalCancelQueuedChatTurnRequest,
  CanonicalSteerQueuedChatTurnRequestSchema, CanonicalChatRunSteeringResponseSchema,
  CanonicalRetryChatTurnRequestSchema, CanonicalChatRunAdmissionResponseSchema, CanonicalChatTurnIdSchema,
  type CanonicalRetryChatTurnRequest, type CanonicalChatRunAdmissionResponse,
  type CanonicalSteerQueuedChatTurnRequest, type CanonicalChatRunSteeringResponse,
  CanonicalChatApiCursorSchema,
  CanonicalChatDetailResponseSchema,
  CanonicalSubmitChatInputRequestSchema,
  CanonicalChatInputSubmissionResponseSchema,
  type CanonicalSubmitChatInputRequest,
  type CanonicalChatInputSubmissionResponse,
  CanonicalChatApprovalDecisionSchema,
  CanonicalChatApprovalSubmissionResponseSchema,
  CanonicalChatIdSchema,
  CanonicalChatListResponseSchema,
  CanonicalChatRecordSchema,
  CanonicalChatRequestIdSchema,
  CanonicalChatRunIdSchema,
  CanonicalChatRunCancellationResponseSchema,
  CanonicalChatTurnAdmissionResponseSchema,
  CanonicalUpdateChatTitleRequestSchema,
  CanonicalUpdateChatUserStateRequestSchema,
  type CanonicalUpdateChatUserStateRequest,
  CanonicalUpdateChatProjectRequestSchema,
  CanonicalUpdateChatLifecycleRequestSchema,
  CanonicalSubmitChatApprovalRequestSchema,
  CanonicalCreateChatRequestSchema,
  CanonicalCreateChatTurnRequestSchema,
  type CanonicalChatDetailResponse,
  type CanonicalChatApprovalDecision,
  type CanonicalChatApprovalSubmissionResponse,
  type CanonicalChatListResponse,
  type CanonicalChatMessage,
  type CanonicalChatMessagePart,
  type CanonicalChatRecord,
  type CanonicalChatRunCancellationResponse,
  type CanonicalCreateChatRequest,
  type CanonicalCreateChatTurnRequest,
  type CanonicalUpdateChatTitleRequest,
  type CanonicalUpdateChatProjectRequest,
  type CanonicalUpdateChatLifecycleRequest,
} from "@matrix-os/contracts";
import type { ChatMessage } from "@/lib/chat";
import { botCreationFailureReason, canonicalChatSafeFailureReason, type BotCreationFailureReason } from "@matrix-os/ui";
import { z } from "zod/v4";

const REQUEST_TIMEOUT_MS = 10_000;

const CanonicalShellChatDeletionSchema = z.object({
  chatId: CanonicalChatIdSchema,
  deletedAt: z.string().max(64),
});
export type CanonicalShellChatDeletion = z.infer<typeof CanonicalShellChatDeletionSchema>;

export interface CanonicalShellChatClient {
  readApprovalDiff?: import("@matrix-os/client").ReadChatApprovalDiff;
  agents?: ChatAgentClient;
  browserPermissions?: BrowserPermissionClient;
  navigation?():Promise<CanonicalChatNavigationResponse>;
  navigationPage(input: CanonicalChatNavigationPageQuery): Promise<CanonicalChatNavigationPageResponse>;
  list(input?: { unreadOnly?: boolean; cursor?: string; projectId?: string; lifecycle?: "active" | "archived"; limit?: number }): Promise<CanonicalChatListResponse>;
  search(query: string, input?: { projectId?: string | null; lifecycle?: "active" | "archived"; limit?: number; cursor?: string }): Promise<CanonicalChatListResponse>;
  openEventStream(input: { cursor?: number; signal: AbortSignal }): Promise<Response>;
  create(input: CanonicalCreateChatRequest): Promise<CanonicalChatRecord>;
  /** The newest page, or the older page `cursor` names. */
  detail(chatId: string, cursor?: string, includeSetupProposals?: boolean): Promise<CanonicalChatDetailResponse>;
  updateReadState(chatId: string, input: CanonicalUpdateChatReadStateRequest): Promise<CanonicalChatRecord>;
  updateTitle(chatId: string, input: CanonicalUpdateChatTitleRequest): Promise<CanonicalChatRecord>;
  updateUserState(chatId: string, input: CanonicalUpdateChatUserStateRequest): Promise<CanonicalChatRecord>;
  updateProject(chatId: string, input: CanonicalUpdateChatProjectRequest): Promise<CanonicalChatRecord>;
  updateLifecycle(chatId: string, input: CanonicalUpdateChatLifecycleRequest): Promise<CanonicalChatRecord>;
  archiveProjectChats(projectId: string): Promise<{ archivedIds: string[]; archived: Array<{ chatId: string; revision: number }>; skippedIds: string[]; archivedCount: number; skippedCount: number }>;
  getSideChat(chatId: string): Promise<CanonicalSideChatSnapshot>;
  createSideChat(chatId: string): Promise<CanonicalSideChatSnapshot>;
  askSideChat(chatId: string, input: CanonicalSideChatTurnRequest): Promise<CanonicalSideChatSnapshot>;
  /** Permanently deletes the Chat; retrying with the same request id is idempotent. */
  delete(chatId: string, clientRequestId: string, archivedRevision?: number): Promise<CanonicalShellChatDeletion>;
  admitTurn(chatId: string, input: CanonicalCreateChatTurnRequest): Promise<CanonicalChatClientAdmission>;
  queueTurn(chatId: string, input: CanonicalCreateChatTurnRequest): Promise<CanonicalChatQueueAdmissionResponse>;
  cancelQueuedTurn(chatId: string, queuedTurnId: string, input: CanonicalCancelQueuedChatTurnRequest): Promise<CanonicalChatQueueCancellationResponse>;
  /** Replaces a queued turn's parts in place (the queued row's Edit), on the route Electron Desktop uses. */
  updateQueuedTurn(chatId: string, queuedTurnId: string, input: CanonicalUpdateQueuedChatTurnRequest): Promise<CanonicalChatQueueUpdateResponse>;
  /** Moves a queued turn into the active run when it reports same-run steering. */
  steerQueuedTurn(chatId: string, runId: string, queuedTurnId: string, input: CanonicalSteerQueuedChatTurnRequest): Promise<CanonicalChatRunSteeringResponse>;
  cancelRun(chatId: string, runId: string, clientRequestId: string): Promise<CanonicalChatRunCancellationResponse>;
  /** Starts a new Run for a failed turn; the same request id is idempotent. */
  retryTurn(chatId: string, turnId: string, input: CanonicalRetryChatTurnRequest): Promise<CanonicalChatRunAdmissionResponse>;
  uploadAttachment(file: ShellAttachmentInput, retryKey?: string): Promise<CanonicalAttachmentReference>;
  deleteAttachment(ownerReference: string): Promise<void>;
  submitInput(chatId: string, runId: string, requestId: string, input: CanonicalSubmitChatInputRequest): Promise<CanonicalChatInputSubmissionResponse>;
  submitApproval(
    chatId: string,
    runId: string,
    approvalId: string,
    decision: CanonicalChatApprovalDecision,
    clientRequestId: string,
    actionDigest?: string,
    browserApproval?: CanonicalSubmitChatApprovalRequest["browserApproval"],
  ): Promise<CanonicalChatApprovalSubmissionResponse>;
}

export interface ShellAttachmentInput {
  name: string;
  type: string;
  data: string;
}

type CanonicalAttachmentReference = Extract<CanonicalChatMessagePart, { type: "attachment_reference" }>;

const MAX_ATTACHMENT_BYTES = MAX_AGENT_ATTACHMENT_BYTES;
const MAX_DATA_URL_LENGTH = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 133;
const DATA_URL = /^data:([^;,]{1,120});base64,([A-Za-z0-9+/]*={0,2})$/;
const SAFE_MIME_TYPE = /^[A-Za-z0-9][A-Za-z0-9.+/-]+$/;
const SAFE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function safeReference(value: string): string {
  if (!SAFE_REFERENCE.test(value)) throw new Error("InvalidCanonicalReference");
  return value;
}

function attachmentBytes(file: ShellAttachmentInput): { bytes: Uint8Array<ArrayBuffer>; mimeType: string } {
  if (file.data.length > MAX_DATA_URL_LENGTH) throw new Error("AttachmentTooLarge");
  const match = DATA_URL.exec(file.data);
  if (!match) throw new Error("InvalidAttachmentData");
  const mimeType = file.type && SAFE_MIME_TYPE.test(file.type) ? file.type : match[1]!;
  if (!SAFE_MIME_TYPE.test(mimeType)) throw new Error("InvalidAttachmentType");
  const decoded = atob(match[2]!);
  if (decoded.length > MAX_ATTACHMENT_BYTES) throw new Error("AttachmentTooLarge");
  const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
  for (let index = 0; index < decoded.length; index += 1) bytes[index] = decoded.charCodeAt(index);
  return { bytes, mimeType };
}

function safeAttachmentName(name: string): { label: string; pathName: string } {
  const label = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120) || "Attachment";
  const pathName = label.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+$/, "Attachment").slice(0, 120);
  return { label, pathName: pathName || "Attachment" };
}

const MAX_ERROR_BODY_BYTES = 4096;

async function readErrorMetadata(response: Response, botPath: boolean): Promise<{ code?: string; reason?: BotCreationFailureReason }> {
  const reader = response.body?.getReader();
  if (!reader) return {};
  try {
    let bytes = 0;
    let text = "";
    const decoder = new TextDecoder();
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_ERROR_BODY_BYTES) {
        await reader.cancel();
        return {};
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    const value: unknown = JSON.parse(text + decoder.decode());
    if (typeof value !== "object" || value === null) return {};
    const error = "error" in value && typeof value.error === "object" && value.error !== null ? value.error : botPath ? value : {};
    const code = "code" in error ? error.code : undefined;
    return { code: canonicalChatSafeFailureReason(code) || botPath && code === "invalid_request" ? code as string : undefined,
      reason: botPath ? botCreationFailureReason(value) : undefined };
  } catch (error) {
    console.warn("[canonical-chat] Error response unavailable:", error instanceof Error ? error.name : "UnknownError");
    return {};
  } finally { reader.releaseLock(); }
}

async function jsonResponse(response: Response, path: string): Promise<unknown> {
  if (!response.ok) {
    const { code, reason } = await readErrorMetadata(response, /^\/api\/chat-agents(?:[/?]|$)/.test(path));
    throw new CanonicalShellChatRequestError(response.status, code, reason);
  }
  return response.json();
}

export class CanonicalShellChatRequestError extends Error {
  constructor(readonly status: number, readonly code?: string, readonly reason?: BotCreationFailureReason) {
    super("Canonical Chat request failed");
    this.name = "CanonicalShellChatRequestError";
  }
}

export function canonicalShellChatFailureMessage(error: unknown): string {
  return (error instanceof CanonicalShellChatRequestError ? canonicalChatSafeFailureReason(error.code) : undefined)
    ?? "Message could not be sent. Try again.";
}

export function isDefinitiveCanonicalChatRejection(error: unknown): boolean {
  return error instanceof CanonicalShellChatRequestError
    && error.status >= 400
    && error.status < 500;
}

/** Read a bounded snapshot on the caller's selected gateway. */
export async function readShellChatNavigation(request: (path: string, init: RequestInit) => Promise<Response>, signal?: AbortSignal): Promise<CanonicalChatNavigationResponse> {
  markChatNavigation("request");
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const response = await request("/api/chat-navigation?version=1&limit=100", {
    headers: { "X-Matrix-Chat-Import-Source": "1", "X-Matrix-Chat-Last-Reply": "1", "X-Matrix-Chat-Failure": "1" }, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new CanonicalShellChatRequestError(response.status);
  const raw = await response.text();
  if (new TextEncoder().encode(raw).byteLength > 2 * 1024 * 1024) throw new Error("NavigationTooLarge");
  return CanonicalChatNavigationResponseSchema.parse(JSON.parse(raw));
}

export type CanonicalShellChatBinding = Pick<ComputerBinding, "signal"> & {
  requestChat(path: string, init: RequestInit & { signal: AbortSignal }): Promise<Response>;
};

export function createCanonicalShellChatClient(options: {
  fetchFn?: typeof fetch;
  createId?: () => string;
  followUpSuggestions?: boolean;
} & ({ gatewayUrl: string; binding?: never } | { binding: CanonicalShellChatBinding; gatewayUrl?: never })): CanonicalShellChatClient {
  const fetchFn = options.fetchFn ?? fetch;
  const fetchResponse = async (path: string, init: RequestInit) => {
    const binding = options.binding;
    if (!binding) return fetchFn(options.gatewayUrl + path, init);
    const signal = init.signal ? AbortSignal.any([binding.signal, init.signal]) : binding.signal;
    signal.throwIfAborted();
    const response = await binding.requestChat(path, { ...init, signal });
    signal.throwIfAborted();
    return response;
  };
  const request = (path: string, init: RequestInit = {}, requestOptions?: { timeoutMs?: number; signal?: AbortSignal }) => {
    // Routine origin endpoints reject Chat projection flags; preserve their exact URL and body.
    const negotiateChatResponse = /^\/api\/chats(?:[/?]|$)/.test(path) && !isRoutineOriginPath(path);
    return fetchResponse(negotiateChatResponse ? chatImportSourceVersionUrl(chatFundingVersionUrl(chatReadStateVersionUrl(path))) : path, {
      ...init,
      ...(negotiateChatResponse ? {
        headers: { ...Object.fromEntries(new Headers(init.headers)), "X-Matrix-Chat-Metadata": "1" },
      } : {}),
      signal: requestOptions?.signal ? AbortSignal.any([requestOptions.signal, AbortSignal.timeout(requestOptions.timeoutMs ?? REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(requestOptions?.timeoutMs ?? REQUEST_TIMEOUT_MS),
    }).then(response => jsonResponse(response, path));
  };
  const createId = options.createId ?? (() => randomUUID().replaceAll("-", ""));
  const client: CanonicalShellChatClient = {
    readApprovalDiff: (ref, signal) => readChatApprovalDiff((path, active) => request(path, { method: "GET" }, { signal: active }), ref, signal),
    browserPermissions: createBrowserPermissionClient((path, method, body) => request(path, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) })),
    agents: createChatAgentClient((path, method, body, requestOptions) => {
      const accept = botRoutineOriginReadAccept(path, method) ?? botSlackReviewPolicyAgentAccept(path, method);
      return request(path, { method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(accept ? { Accept: accept } : {}) },
      }, requestOptions);
    }, {
      create: input => client.create(input),
      detail: id => client.detail(id, undefined, true),
      admitTurn: (id, input) => client.admitTurn(id, input),
      cancelRun: (id, runId, requestId) => client.cancelRun(id, runId, requestId),
    }),
    async openEventStream({ cursor, signal }) {
      const path = chatFollowUpSuggestionsUrl("/api/chats/events", options.followUpSuggestions === true);
      const response = await fetchResponse(chatImportSourceVersionUrl(chatFundingVersionUrl(chatEventVersionUrl(chatReadStateVersionUrl(chatMessageVersionUrl(path, true)), "2"))), {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          "X-Matrix-Chat-Protocol": "2",
          "X-Matrix-Chat-Metadata": "1",
          ...(cursor === undefined ? {} : { "Last-Event-ID": String(cursor) }),
        },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5 * 60 * 1000)]),
      });
      if (!response.ok) throw new CanonicalShellChatRequestError(response.status);
      return response;
    },
    navigation: () => readShellChatNavigation(fetchResponse),
    async navigationPage(input) {
      const parsed = CanonicalChatNavigationPageQuerySchema.parse(input);
      const query = new URLSearchParams({ group: parsed.group, limit: String(parsed.limit) });
      if (parsed.projectId) query.set("projectId", parsed.projectId);
      if (parsed.cursor) query.set("cursor", parsed.cursor);
      return CanonicalChatNavigationPageResponseSchema.parse(await request(`/api/chat-navigation/page?${query}`));
    },
    async list(input = {}) {
      markChatNavigation("legacy-request");
      const query = new URLSearchParams({ limit: String(input.limit ?? 100) });
      if (input.projectId) query.set("projectId", input.projectId);
      else if (input.lifecycle !== "archived") query.set("scope", "global");
      if (input.unreadOnly) query.set("unread", "true");
      if (input.cursor) query.set("cursor", input.cursor);
      if (input.lifecycle) query.set("lifecycle", input.lifecycle);
      return CanonicalChatListResponseSchema.parse(await request(`/api/chats?${query}`));
    },
    async search(query, input = {}) {
      const normalized = z.string().trim().min(1).max(200).parse(query);
      const params = new URLSearchParams({ query: normalized, limit: String(input.limit ?? 50), lifecycle: input.lifecycle ?? "active" });
      const projectId = CanonicalCreateChatRequestSchema.shape.projectId.nullable().parse(input.projectId);
      if (projectId === null) params.set("scope", "global");
      else if (projectId !== undefined) params.set("projectId", projectId);
      if (input.cursor) params.set("cursor", CanonicalChatApiCursorSchema.parse(input.cursor));
      return CanonicalChatListResponseSchema.parse(await request(`/api/chats/search?${params}`));
    },
    async create(input) {
      const body = CanonicalCreateChatRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await request("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
    },
    async detail(chatId, cursor, includeSetupProposals) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const query = new URLSearchParams({ limit: "200" });
      if (cursor !== undefined) query.set("cursor", CanonicalChatApiCursorSchema.parse(cursor));
      const path = chatFollowUpSuggestionsUrl(`/api/chats/${encodeURIComponent(id)}?${query}`, options.followUpSuggestions === true);
      return CanonicalChatDetailResponseSchema.parse(await request(chatMessageVersionUrl(includeSetupProposals ? chatBotCreationVersionUrl(path) : path, true),
        includeSetupProposals ? { headers: { Accept: BOT_SLACK_REVIEW_POLICY_ACCEPT } } : undefined));
    },
    async updateReadState(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalUpdateChatReadStateRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/read-state`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    async delete(chatId, clientRequestId, archivedRevision) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const query = new URLSearchParams({ clientRequestId: CanonicalChatRequestIdSchema.parse(clientRequestId) });
      if (archivedRevision !== undefined) query.set("baseRevision", String(CanonicalDeleteArchivedChatRequestSchema.parse({ clientRequestId, baseRevision: archivedRevision }).baseRevision));
      const path = `/api/chats/${encodeURIComponent(id)}${archivedRevision === undefined ? "" : "/archived"}`;
      const deletion = CanonicalShellChatDeletionSchema.parse(await request(`${path}?${query}`, {
        method: "DELETE",
      }));
      if (deletion.chatId !== id) throw new Error("UnexpectedChatDeletion");
      return deletion;
    },
    async updateTitle(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalUpdateChatTitleRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/title`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
    },
    async updateProject(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalUpdateChatProjectRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/project`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
    },
    async updateUserState(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalUpdateChatUserStateRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/user-state`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    async updateLifecycle(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalUpdateChatLifecycleRequestSchema.parse(input);
      return CanonicalChatRecordSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/lifecycle`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }));
    },
    async archiveProjectChats(projectId) {
      const id = CanonicalCreateChatRequestSchema.shape.projectId.unwrap().parse(projectId);
      return z.object({
        archivedIds: z.array(CanonicalChatIdSchema).max(10000),
        archived: z.array(z.object({ chatId: CanonicalChatIdSchema, revision: z.number().int().nonnegative() }).strict()).max(10000),
        skippedIds: z.array(CanonicalChatIdSchema).max(10000),
        archivedCount: z.number().int().nonnegative(), skippedCount: z.number().int().nonnegative(),
      }).strict().parse(await request(`/api/projects/${encodeURIComponent(id)}/chats/archive`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      }));
    },
    async getSideChat(chatId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      return CanonicalSideChatSnapshotSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/side-chat`));
    },
    async createSideChat(chatId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      return CanonicalSideChatSnapshotSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/side-chat`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      }));
    },
    async askSideChat(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalSideChatTurnRequestSchema.parse(input);
      return CanonicalSideChatSnapshotSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/side-chat/turns`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }, { timeoutMs: 100_000 }));
    },
    async admitTurn(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalCreateChatTurnRequestSchema.parse(input);
      const path = chatFollowUpSuggestionsUrl(`/api/chats/${encodeURIComponent(id)}/turns`, options.followUpSuggestions === true);
      const responsePath = (path: string) => chatMessageVersionUrl(body.botCreation ? chatBotCreationVersionUrl(path) : path, true);
      try {
        return CanonicalChatTurnAdmissionResponseSchema.parse(await request(responsePath(path), {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        }));
      } catch (error: unknown) {
        const ambiguous = error instanceof TypeError
          || error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError")
          || error instanceof CanonicalShellChatRequestError && error.status >= 500;
        if (ambiguous) {
          const recovered = await recoverCanonicalChatAdmission(id, body,
            requestHash => request(responsePath(`/api/chats/${encodeURIComponent(id)}/turn-admissions/${encodeURIComponent(body.clientRequestId)}?requestHash=${requestHash}`)),
            () => request(responsePath(`/api/chats/${encodeURIComponent(id)}?limit=200`)));
          if (recovered) return recovered;
        }
        throw error;
      }
    },
    async queueTurn(chatId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const body = CanonicalQueueChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueAdmissionResponseSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/queued-turns`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    async cancelQueuedTurn(chatId, queuedTurnId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const queueId = CanonicalChatQueuedTurnIdSchema.parse(queuedTurnId);
      const body = CanonicalCancelQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueCancellationResponseSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/queued-turns/${encodeURIComponent(queueId)}`, {
        method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    async updateQueuedTurn(chatId, queuedTurnId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const queueId = CanonicalChatQueuedTurnIdSchema.parse(queuedTurnId);
      const body = CanonicalUpdateQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueUpdateResponseSchema.parse(await request(`/api/chats/${encodeURIComponent(id)}/queued-turns/${encodeURIComponent(queueId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }));
    },
    async steerQueuedTurn(chatId, runId, queuedTurnId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const queueId = CanonicalChatQueuedTurnIdSchema.parse(queuedTurnId);
      const body = CanonicalSteerQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatRunSteeringResponseSchema.parse(await request(
        chatMessageVersionUrl(`/api/chats/${encodeURIComponent(id)}/runs/${encodeURIComponent(parsedRunId)}/queued-turns/${encodeURIComponent(queueId)}/steer`, true),
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      ));
    },
    async cancelRun(chatId, runId, clientRequestId) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const parsedRequestId = CanonicalChatRequestIdSchema.parse(clientRequestId);
      return CanonicalChatRunCancellationResponseSchema.parse(await request(
        `/api/chats/${encodeURIComponent(id)}/runs/${encodeURIComponent(parsedRunId)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientRequestId: parsedRequestId }),
        },
      ));
    },
    async uploadAttachment(file, retryKey) {
      const { bytes, mimeType } = attachmentBytes(file);
      // Ambiguous retries must keep identical references in the admitted payload.
      // Hash content as well as the request key so changed files never overwrite it.
      const id = retryKey
        ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
          new TextEncoder().encode(JSON.stringify([retryKey, file.name, mimeType, file.data])))),
        (byte) => byte.toString(16).padStart(2, "0")).join("")
        : createId().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
      if (!id) throw new Error("InvalidAttachmentId");
      const { label, pathName } = safeAttachmentName(file.name);
      const path = `temporary/desktop-chat/${id}-${pathName}`;
      const response = await request(`/api/files/blob?path=${encodeURIComponent(path)}`, {
        method: "PUT",
        headers: { "Content-Type": mimeType },
        body: new Blob([bytes], { type: mimeType }),
      });
      if (typeof response !== "object" || response === null
        || !("ok" in response) || response.ok !== true
        || !("path" in response) || response.path !== path
        || !("size" in response) || response.size !== bytes.byteLength) {
        throw new Error("InvalidAttachmentUploadResponse");
      }
      return {
        type: "attachment_reference",
        attachmentId: `shell_upload_${id}`,
        kind: mimeType.startsWith("image/") ? "image" : "file",
        label,
        mimeType,
        sizeBytes: bytes.byteLength,
        ownerReference: path,
      };
    },
    async deleteAttachment(ownerReference) {
      if (!isDirectChatAttachmentReference(ownerReference)) {
        throw new Error("InvalidAttachmentReference");
      }
      const response = await request(`/api/files/blob?path=${encodeURIComponent(ownerReference)}`, {
        method: "DELETE",
      });
      if (typeof response !== "object" || response === null
        || !("ok" in response) || response.ok !== true
        || !("path" in response) || response.path !== ownerReference
        || !("deleted" in response) || typeof response.deleted !== "boolean") {
        throw new Error("InvalidAttachmentDeleteResponse");
      }
    },
    async submitInput(chatId, runId, requestId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const parsedRequestId = safeReference(requestId);
      const body = CanonicalSubmitChatInputRequestSchema.parse(input);
      return CanonicalChatInputSubmissionResponseSchema.parse(await request(
        `/api/chats/${encodeURIComponent(id)}/runs/${encodeURIComponent(parsedRunId)}/inputs/${encodeURIComponent(parsedRequestId)}`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      ));
    },
    async retryTurn(chatId, turnId, input) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const parsedTurnId = CanonicalChatTurnIdSchema.parse(turnId);
      const body = CanonicalRetryChatTurnRequestSchema.parse(input);
      return CanonicalChatRunAdmissionResponseSchema.parse(await request(
        `/api/chats/${encodeURIComponent(id)}/turns/${encodeURIComponent(parsedTurnId)}/runs`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      ));
    },
    async submitApproval(chatId, runId, approvalId, decision, clientRequestId, actionDigest, browserApproval) {
      const id = CanonicalChatIdSchema.parse(chatId);
      const parsedRunId = CanonicalChatRunIdSchema.parse(runId);
      const parsedApprovalId = safeReference(approvalId);
      const body = CanonicalSubmitChatApprovalRequestSchema.parse({
        clientRequestId: CanonicalChatRequestIdSchema.parse(clientRequestId),
        decision: CanonicalChatApprovalDecisionSchema.parse(decision),
        ...(browserApproval ? { browserApproval } : {}),
        ...(actionDigest !== undefined ? { actionDigest } : {}),
      });
      return CanonicalChatApprovalSubmissionResponseSchema.parse(await request(
        `/api/chats/${encodeURIComponent(id)}/runs/${encodeURIComponent(parsedRunId)}/approvals/${encodeURIComponent(parsedApprovalId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      ));
    },
  };
  return client;
}

function partText(part: CanonicalChatMessage["parts"][number]): string | null {
  if (part.type === "text" || part.type === "summary") return part.text;
  if (part.type === "status") return part.detail ? `${part.label}: ${part.detail}` : part.label;
  if (part.type === "tool_request") return `Using ${part.label}...`;
  if (part.type === "tool_result") return part.text ?? `Tool ${part.outcome}`;
  if (part.type === "approval_request") return `${part.title}: ${part.description}`;
  if (part.type === "approval_result") return `Approval ${part.decision.replaceAll("_", " ")}`;
  if (part.type === "attachment_reference") return null;
  if (part.type === "resource_reference") return `Referenced ${part.resource.label}`;
  if (part.type === "invocation_reference") return part.invocation.invocation;
  return null;
}

export function projectCanonicalMessages(messages: CanonicalChatMessage[]): ChatMessage[] {
  messages = canonicalAssistantOutputMessages(messages);
  const resolvedApprovals = new Set(messages.flatMap((message) => message.parts.flatMap((part) =>
    part.type === "approval_result" && message.runId
      ? [`${message.runId}\0${part.approvalId}`]
      : [])));
  return messages.flatMap((message) => {
    const attachments = message.parts.flatMap((part) => {
      if (part.type !== "attachment_reference") return [];
      const resource = part.resource ?? (part.ownerReference
        ? { kind: "home" as const, path: part.ownerReference }
        : undefined);
      return [{
        id: part.attachmentId,
        label: part.label,
        kind: part.kind === "image" ? "image" as const : "file" as const,
        path: part.ownerReference,
        ...(part.kind === "image" && resource ? { src: filePreviewContentUrl(resource) } : {}),
      }];
    });
    const content = message.parts.map(partText).filter((part): part is string => part !== null).join("\n");
    if (!content && !attachments.length) return [];
    const toolRequest = message.parts.find((part) => part.type === "tool_request");
    const approvalRequest = message.parts.find((part) => part.type === "approval_request");
    return [{
      id: message.id,
      role: message.role === "user" || message.role === "assistant" ? message.role : "system",
      content,
      timestamp: Date.parse(message.createdAt),
      ...(attachments.length ? { attachments } : {}),
      ...(toolRequest?.type === "tool_request" ? { tool: toolRequest.name } : {}),
      ...(message.runId ? { requestId: message.runId } : {}),
      ...(approvalRequest?.type === "approval_request" ? { metadata: { canonicalApproval: {
        ...(message.runId ? { runId: message.runId } : {}),
        approvalId: approvalRequest.approvalId,
        ...(approvalRequest.actionDigest ? { actionDigest: approvalRequest.actionDigest } : {}),
        title: approvalRequest.title,
        description: approvalRequest.description,
        risk: approvalRequest.risk,
        allowedDecisions: approvalRequest.allowedDecisions,
        pending: !message.runId
          || !resolvedApprovals.has(`${message.runId}\0${approvalRequest.approvalId}`),
      } } } : {}),
    }];
  });
}

import type { ChatNavigationRecord } from "@matrix-os/ui";
/** Row actions remain owner/runtime scoped even for chats outside the loaded rail. */
export function createCanonicalChatRowActions({
  client,
  isCurrent,
  records,
  publish,
  reportFailure,
}: {
  client: CanonicalShellChatClient;
  isCurrent(): boolean;
  records(): readonly ChatNavigationRecord[];
  publish(record: CanonicalChatRecord): void;
  reportFailure(): void;
}) {
  const apply = async (id: string, update: (record: ChatNavigationRecord) => Promise<CanonicalChatRecord>) => {
    if (!isCurrent()) return false;
    try {
      const current = records().find((record) => record.chat.id === id) ?? (await client.detail(id)).record;
      if (!isCurrent()) return false;
      const updated = await update(current);
      if (!isCurrent()) return false;
      publish(updated);
      return true;
    } catch (cause: unknown) {
      console.warn("[chat-row] Update failed:", cause instanceof Error ? cause.name : "UnknownError");
      if (isCurrent()) reportFailure();
      return false;
    }
  };
  return {
    pin: (id: string, pinned: boolean) => apply(id, () => client.updateUserState(id, { pinned })),
    move: (id: string, projectId: string | null) =>
      apply(id, (record) =>
        client.updateProject(id, {
          baseRevision: record.chat.revision,
          projectId,
        }),
      ),
  };
}
