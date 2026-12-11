import { acceptsBotSlackReviewPolicy, CanonicalDeleteArchivedChatRequestSchema, ChatBotCreationWireVersionSchema, projectChatBotCreationResponse, ROUTINE_CREATION_PROOF_HEADER, ROUTINE_FULL_ACCESS_PROOF_HEADER } from "@matrix-os/contracts";
import type { ResolveFolderProject } from "../project-folder-metadata.js";
import { ownerHttpInputProvenance } from "./owner-http-input.js";
import { isRoutineDirectResourcePath } from "./routine-direct-visibility.js";
import { isRoutineDirectChatId } from "../bots/routine-direct-chat-identity.js";
import type { ApprovalProvenance } from "./approval-submission.js";
import { CanonicalChatNavigationQuerySchema, CanonicalChatNavigationResponseSchema, CanonicalChatNavigationPageQuerySchema, CanonicalChatNavigationPageResponseSchema, type CanonicalChatNavigationQuery, type CanonicalChatNavigationResponse, type CanonicalChatNavigationPageQuery, type CanonicalChatNavigationPageResponse } from "@matrix-os/contracts";
import { projectChatRecipeSources } from "./recipe-source-wire.js";
import { ChatMetadataVersionSchema, projectChatMetadata, ChatImportSourceVersionSchema, projectChatImportSource, chatNavigationWireVersions, projectChatNavigationWire } from "./metadata-wire.js";
import { projectChatFundingErrors } from "./funding-error-wire.js";
import { ChatFundingWireVersionSchema } from "@matrix-os/contracts";
import { LegacyUpdateChatTitleRequestSchema, type LegacyUpdateChatTitleRequest } from "@matrix-os/contracts";
import { ChatReadStateWireVersionSchema, projectChatReadStateResponse } from "@matrix-os/contracts";
import { CanonicalUpdateChatReadStateRequestSchema, type CanonicalUpdateChatReadStateRequest } from "@matrix-os/contracts";
import { ChatInputWireVersionSchema, ChatCommandPreviewWireVersionSchema } from "@matrix-os/contracts";
import { CanonicalSubmitChatInputRequestSchema, CanonicalChatInputSubmissionResponseSchema, type CanonicalSubmitChatInputRequest, type CanonicalChatInputSubmissionResponse } from "@matrix-os/contracts";
import {
  ChatAssistantTextWireVersionSchema,
  ChatQuestionDescriptionWireVersionSchema,
  ChatMessageWireVersionSchema,
  ChatRoutineReceiptWireVersionSchema,
  ChatFollowUpSuggestionsVersionSchema,
  projectChatMessageResponse,
  CanonicalAcknowledgeChatCompletionRequestSchema,
  CanonicalCancelChatRunRequestSchema,
  CanonicalCancelQueuedChatTurnRequestSchema,
  CanonicalChatApiCursorSchema,
  CanonicalChatDetailResponseSchema,
  CanonicalChatIdSchema,
  CanonicalChatListResponseSchema,
  CanonicalChatRecordSchema,
  CanonicalChatRequestIdSchema,
  CanonicalChatApprovalSubmissionResponseSchema,
  CanonicalChatApprovalOutcomeResponseSchema,
  CanonicalChatRunCancellationResponseSchema,
  CanonicalChatRunSteeringResponseSchema,
  CanonicalChatRunAdmissionResponseSchema,
  CanonicalChatRunIdSchema,
  CanonicalChatQueueAdmissionResponseSchema,
  CanonicalChatQueueCancellationResponseSchema,
  CanonicalChatQueueReorderResponseSchema,
  CanonicalChatQueueUpdateResponseSchema,
  CanonicalChatQueuedTurnIdSchema,
  CanonicalChatTurnIdSchema,
  CanonicalChatTurnAdmissionResponseSchema,
  CanonicalChatSafeErrorSchema,
  CanonicalCreateChatRequestSchema,
  CanonicalCreateChatTargetRequestSchema,
  CanonicalCreateChatTurnRequestSchema,
  CanonicalQueueChatTurnRequestSchema,
  CanonicalReorderQueuedChatTurnsRequestSchema,
  CanonicalUpdateQueuedChatTurnRequestSchema,
  CanonicalSteerQueuedChatTurnRequestSchema,
  CanonicalSubmitChatApprovalRequestSchema,
  CanonicalRetryChatTurnRequestSchema,
  CanonicalSteerChatRunRequestSchema,
  CanonicalUpdateChatProjectRequestSchema,
  CanonicalUpdateChatLifecycleRequestSchema,
  CanonicalUpdateChatTitleRequestSchema,
  CanonicalUpdateChatUserStateRequestSchema,
  type CanonicalChatDetailResponse,
  type CanonicalChatListResponse,
  type CanonicalChatRecord,
  type CanonicalChatApprovalSubmissionResponse,
  type CanonicalChatApprovalOutcomeResponse,
  type CanonicalChatRunCancellationResponse,
  type CanonicalChatRunSteeringResponse,
  type CanonicalChatRunAdmissionResponse,
  type CanonicalChatQueueAdmissionResponse,
  type CanonicalChatQueueCancellationResponse,
  type CanonicalChatQueueReorderResponse,
  type CanonicalChatQueueUpdateResponse,
  type CanonicalChatTurnAdmissionResponse,
  type CanonicalCancelChatRunRequest,
  type CanonicalCancelQueuedChatTurnRequest,
  type CanonicalCreateChatRequest,
  type CanonicalCreateChatTurnRequest,
  type CanonicalQueueChatTurnRequest,
  type CanonicalReorderQueuedChatTurnsRequest,
  type CanonicalUpdateQueuedChatTurnRequest,
  type CanonicalSteerQueuedChatTurnRequest,
  type CanonicalSubmitChatApprovalRequest,
  type CanonicalRetryChatTurnRequest,
  type CanonicalSteerChatRunRequest,
  type CanonicalUpdateChatProjectRequest,
  type CanonicalUpdateChatLifecycleRequest,
  type CanonicalUpdateChatTitleRequest,
  type CanonicalUpdateChatUserStateRequest,
} from "@matrix-os/contracts";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  isInteractiveOwnerPrincipal,
  isRequestPrincipalError,
  mapRequestPrincipalError,
  type RequestPrincipal,
} from "../request-principal.js";
import type { ChatOwner } from "./records.js";
import { CanonicalChatOrchestrationError, mapRepositoryError } from "./orchestrator.js";
import {
  createCanonicalChatEventStream,
} from "./event-stream.js";

export { createCanonicalChatEventStream } from "./event-stream.js";

const CHAT_CREATE_BODY_LIMIT = 96 * 1024;
const CHAT_TURN_BODY_LIMIT = 128 * 1024;
const CHAT_CANCEL_BODY_LIMIT = 4 * 1024;
const CHAT_UPDATE_BODY_LIMIT = 4 * 1024;
const CHAT_ACKNOWLEDGEMENT_BODY_LIMIT = 4 * 1024;
const ChatApprovalIdSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);

const ChatListQuerySchema = z.object({
  unread: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  lifecycle: z.enum(["active", "archived"]).optional(),
  projectId: CanonicalCreateChatRequestSchema.shape.projectId.optional(),
  scope: z.enum(["global"]).optional(),
  cursor: CanonicalChatApiCursorSchema.optional(),
}).strict().refine((input) => input.scope === undefined || input.projectId === undefined, {
  message: "Global scope cannot include a Project",
});

const ChatSearchQuerySchema = z.object({
  query: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: CanonicalChatApiCursorSchema.optional(),
  projectId: CanonicalCreateChatRequestSchema.shape.projectId.optional(),
  lifecycle: z.enum(["active", "archived"]).optional(),
  scope: z.enum(["global"]).optional(),
}).strict().refine((input) => input.scope === undefined || input.projectId === undefined, {
  message: "Global scope cannot include a Project",
});

const ChatDetailQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(200),
  cursor: CanonicalChatApiCursorSchema.optional(),
}).strict();

export interface CanonicalChatRouteService {
  navigation?(owner: ChatOwner, input: CanonicalChatNavigationQuery, includeCurrentAction?: boolean): Promise<CanonicalChatNavigationResponse>;
  navigationPage?(owner: ChatOwner, input: CanonicalChatNavigationPageQuery, includeCurrentAction?: boolean): Promise<CanonicalChatNavigationPageResponse>;
  /** `server` is gateway-only (the board's task worktree); the HTTP route never passes it. */
  create(owner: ChatOwner, input: CanonicalCreateChatRequest, server?: { defaultWorktreeId?: string; ticket?: unknown }): Promise<CanonicalChatRecord>;
  updateProject(
    owner: ChatOwner,
    chatId: string,
    input: CanonicalUpdateChatProjectRequest,
  ): Promise<CanonicalChatRecord>;
  updateLifecycle(owner: ChatOwner, chatId: string, input: CanonicalUpdateChatLifecycleRequest): Promise<CanonicalChatRecord>;
  archiveProjectChats(owner: ChatOwner, projectId: string): Promise<{
    archivedIds: string[]; archived: Array<{ chatId: string; revision: number }>;
    skippedIds: string[]; archivedCount: number; skippedCount: number;
  }>;
  updateTitle(
    owner: ChatOwner,
    chatId: string,
    input: CanonicalUpdateChatTitleRequest,
  ): Promise<CanonicalChatRecord>;
  updateLegacyTitle(owner: ChatOwner, chatId: string, input: LegacyUpdateChatTitleRequest): Promise<CanonicalChatRecord>;
  updateReadState(owner: ChatOwner, chatId: string, input: CanonicalUpdateChatReadStateRequest): Promise<CanonicalChatRecord>;
  updateUserState(
    owner: ChatOwner,
    chatId: string,
    input: CanonicalUpdateChatUserStateRequest,
  ): Promise<CanonicalChatRecord>;
  acknowledgeCompletion(
    owner: ChatOwner,
    chatId: string,
    runId: string,
  ): Promise<CanonicalChatRecord>;
  delete(owner: ChatOwner, chatId: string, clientRequestId: string, archivedRevision?: number): Promise<{ chatId: string; deletedAt: string }>;
  list(owner: ChatOwner, input: {
    unreadOnly?: boolean;
    limit: number;
    lifecycle?: "active" | "archived";
    projectId?: string | null;
    cursor?: string;
  }): Promise<CanonicalChatListResponse>;
  search(owner: ChatOwner, input: {
    query: string;
    limit: number;
    cursor?: string;
    projectId?: string | null;
    lifecycle?: "active" | "archived";
  }): Promise<CanonicalChatListResponse>;
  getDetail(owner: ChatOwner, chatId: string, input: {
    limit: number;
    cursor?: string;
  }): Promise<CanonicalChatDetailResponse | null>;
  getTurnAdmission?(
    owner: ChatOwner, chatId: string, clientRequestId: string, requestHash: string,
  ): Promise<CanonicalChatTurnAdmissionResponse | null>;
  getApprovalOutcome(owner: ChatOwner, chatId: string, runId: string, approvalId: string): Promise<CanonicalChatApprovalOutcomeResponse | null>;
  admitTurn(
    principal: RequestPrincipal,
    owner: ChatOwner,
    chatId: string,
    input: CanonicalCreateChatTurnRequest,
    provenance?: import("./turn-admission.js").CanonicalTurnProvenance,
  ): Promise<CanonicalChatTurnAdmissionResponse>;
  enqueueQueuedTurn(
    principal: RequestPrincipal,
    owner: ChatOwner,
    chatId: string,
    input: CanonicalQueueChatTurnRequest,
    provenance?: import("./turn-admission.js").CanonicalTurnProvenance,
  ): Promise<CanonicalChatQueueAdmissionResponse>;
  cancelQueuedTurn(
    owner: ChatOwner,
    chatId: string,
    queuedTurnId: string,
    input: CanonicalCancelQueuedChatTurnRequest,
  ): Promise<CanonicalChatQueueCancellationResponse>;
  reorderQueuedTurns(
    owner: ChatOwner,
    chatId: string,
    input: CanonicalReorderQueuedChatTurnsRequest,
  ): Promise<CanonicalChatQueueReorderResponse>;
  updateQueuedTurn(
    owner: ChatOwner,
    chatId: string,
    queuedTurnId: string,
    input: CanonicalUpdateQueuedChatTurnRequest,
  ): Promise<CanonicalChatQueueUpdateResponse>;
  steerQueuedTurn(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    queuedTurnId: string,
    input: CanonicalSteerQueuedChatTurnRequest,
  ): Promise<CanonicalChatRunSteeringResponse>;
  steerRun(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    input: CanonicalSteerChatRunRequest,
  ): Promise<CanonicalChatRunSteeringResponse>;
  cancelRun(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    input: CanonicalCancelChatRunRequest,
  ): Promise<CanonicalChatRunCancellationResponse>;
  submitInput(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    requestId: string,
    input: CanonicalSubmitChatInputRequest,
  ): Promise<CanonicalChatInputSubmissionResponse>;
  submitApproval(
    owner: ChatOwner,
    chatId: string,
    runId: string,
    approvalId: string,
    input: CanonicalSubmitChatApprovalRequest,
    provenance?: ApprovalProvenance,
  ): Promise<CanonicalChatApprovalSubmissionResponse>;
  retryTurn(
    principal: RequestPrincipal,
    owner: ChatOwner,
    chatId: string,
    turnId: string,
    input: CanonicalRetryChatTurnRequest,
  ): Promise<CanonicalChatRunAdmissionResponse>;
}

function ownerFromPrincipal(principal: RequestPrincipal): ChatOwner {
  return { type: "personal", ownerId: principal.userId };
}

export async function closeCanonicalChatEventLifecycle(options: {
  stream: Pick<ReturnType<typeof createCanonicalChatEventStream>, "shutdown">;
  releaseRepository(): Promise<void>;
}): Promise<void> {
  options.stream.shutdown();
  await options.releaseRepository();
}

function bodyTooLarge(c: Context) {
  return c.json({ error: "Request body too large" }, 413);
}

function validationError(c: Context) {
  return c.json({ error: "Invalid request" }, 400);
}

function notFound(c: Context) {
  return c.json({
    error: CanonicalChatSafeErrorSchema.parse({
      code: "chat_not_found",
      safeMessage: "Chat not found.",
      retryable: false,
    }),
  }, 404);
}

function handleError(c: Context, error: unknown) {
  if (error instanceof Error && error.name === "BodyLimitError") {
    return bodyTooLarge(c);
  }
  if (isRequestPrincipalError(error)) {
    const mapped = mapRequestPrincipalError(error, "Chat request failed");
    if (mapped.log) console.error("[chat/routes] Request principal misconfigured:", error.name);
    return c.json(mapped.body, mapped.status);
  }
  if (error instanceof CanonicalChatOrchestrationError) {
    return c.json({ error: error.safeError }, error.status);
  }
  try {
    mapRepositoryError(error);
  } catch (mapped: unknown) {
    if (mapped instanceof CanonicalChatOrchestrationError) {
      return c.json({ error: mapped.safeError }, mapped.status);
    }
  }
  if (typeof error === "object" && error !== null && "issues" in error) {
    return validationError(c);
  }
  console.error(
    "[chat/routes] Canonical Chat request failed:",
    error instanceof Error ? error.name : "UnknownError",
  );
  return c.json({
    error: CanonicalChatSafeErrorSchema.parse({
      code: "service_unavailable",
      safeMessage: "Chat is temporarily unavailable.",
      retryable: true,
      recoveryActions: ["retry"],
    }),
  }, 503);
}

function chatJson(context: Context, value: object, status: 200 | 201 | 202 = 200) {
  context.header("Vary", "Accept", { append: true });
  return context.json(projectChatReadStateResponse(projectChatRecipeSources(projectChatImportSource(projectChatBotCreationResponse(value,
    ChatBotCreationWireVersionSchema.parse(context.req.query("botCreationVersion")), acceptsBotSlackReviewPolicy(context.req.header("Accept"))),
    ChatImportSourceVersionSchema.parse(context.req.query("importSourceVersion")))),
    ChatReadStateWireVersionSchema.parse(context.req.query("readStateVersion"))), status);
}

export function createCanonicalChatRoutes(options: {
  service: CanonicalChatRouteService;
  folderProject?: { ownerId: string; resolve: ResolveFolderProject };
  getPrincipal: (context: Context) => RequestPrincipal;
}): Hono {
  const routes = new Hono();
  routes.use("/api/chats/*", async (context, next) => {
    if (isRoutineDirectResourcePath(context.req.path)) return notFound(context);
    if (!ChatBotCreationWireVersionSchema.safeParse(context.req.query("botCreationVersion")).success
      || (context.req.queries("botCreationVersion")?.length ?? 0) > 1
      || !ChatImportSourceVersionSchema.safeParse(context.req.query("importSourceVersion")).success
      || (context.req.queries("importSourceVersion")?.length ?? 0) > 1
      || !ChatMessageWireVersionSchema.safeParse(context.req.query("messageVersion")).success
      || !ChatAssistantTextWireVersionSchema.safeParse(context.req.query("assistantTextVersion")).success
      || (context.req.queries("assistantTextVersion")?.length ?? 0) > 1
      || !ChatQuestionDescriptionWireVersionSchema.safeParse(context.req.query("questionDescriptionVersion")).success
      || (context.req.queries("questionDescriptionVersion")?.length ?? 0) > 1
      || !ChatRoutineReceiptWireVersionSchema.safeParse(context.req.query("routineReceiptVersion")).success
      || (context.req.queries("routineReceiptVersion")?.length ?? 0) > 1
      || !ChatFollowUpSuggestionsVersionSchema.safeParse(context.req.query("followUpSuggestions")).success
      || (context.req.queries("followUpSuggestions")?.length ?? 0) > 1
      || !ChatInputWireVersionSchema.safeParse(context.req.query("inputVersion")).success
      || !ChatCommandPreviewWireVersionSchema.safeParse(context.req.query("commandPreviewVersion")).success
      || (context.req.queries("commandPreviewVersion")?.length ?? 0) > 1
      || !ChatReadStateWireVersionSchema.safeParse(context.req.query("readStateVersion")).success) {
      return validationError(context);
    }
    const metadataVersion = ChatMetadataVersionSchema.safeParse(context.req.header("x-matrix-chat-metadata"));
    if (!metadataVersion.success) return validationError(context);
    const fundingVersion = ChatFundingWireVersionSchema.safeParse(context.req.query("fundingVersion"));
    if (!fundingVersion.success || (context.req.queries("fundingVersion")?.length ?? 0) > 1) return validationError(context);
    await next();
    context.header("Vary", "X-Matrix-Chat-Metadata", { append: true });
    if ((metadataVersion.data === "0" || fundingVersion.data === "0") && context.res.headers.get("content-type")?.includes("application/json")) {
      const payload = projectChatFundingErrors(projectChatMetadata(await context.res.json(), metadataVersion.data), fundingVersion.data);
      const headers = new Headers(context.res.headers);
      headers.delete("content-length");
      context.res = new Response(JSON.stringify(payload), { status: context.res.status, headers });
    }
  });
  const createBodyLimit = bodyLimit({ maxSize: CHAT_CREATE_BODY_LIMIT, onError: bodyTooLarge });
  const turnBodyLimit = bodyLimit({ maxSize: CHAT_TURN_BODY_LIMIT, onError: bodyTooLarge });
  const cancelBodyLimit = bodyLimit({ maxSize: CHAT_CANCEL_BODY_LIMIT, onError: bodyTooLarge });
  const updateBodyLimit = bodyLimit({ maxSize: CHAT_UPDATE_BODY_LIMIT, onError: bodyTooLarge });
  const acknowledgementBodyLimit = bodyLimit({
    maxSize: CHAT_ACKNOWLEDGEMENT_BODY_LIMIT,
    onError: bodyTooLarge,
  });

  routes.delete("/api/chats/:chatId/archived", cancelBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const input = CanonicalDeleteArchivedChatRequestSchema.parse({
        clientRequestId: context.req.query("clientRequestId"),
        baseRevision: z.string().regex(/^\d+$/).transform(Number).parse(context.req.query("baseRevision")),
      });
      return chatJson(context, await options.service.delete(
        ownerFromPrincipal(options.getPrincipal(context)), chatId, input.clientRequestId, input.baseRevision,
      ));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.delete("/api/chats/:chatId", cancelBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const clientRequestId = z.string().trim().min(1).max(128).parse(context.req.query("clientRequestId"));
      return chatJson(context, await options.service.delete(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        clientRequestId,
      ));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post("/api/chats", createBodyLimit, async (context) => {
    try {
      const parsed = CanonicalCreateChatTargetRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      // The schema guarantees req_. Keep scheduler backing Chat keys private across retries.
      if (isRoutineDirectChatId(parsed.data.clientRequestId.slice("req_".length))) return validationError(context);
      const principal = options.getPrincipal(context);
      const { folderPath, ...input } = parsed.data;
      if (folderPath !== undefined) {
        if (!options.folderProject) return context.json({ error: "Project workspace unavailable" }, 503);
        if (principal.userId !== options.folderProject.ownerId || !isInteractiveOwnerPrincipal(context, principal)) {
          return notFound(context);
        }
        const folder = await options.folderProject.resolve({ path: folderPath, ownerScope: { type: "user", id: principal.userId } });
        if (!folder.ok) return context.json({ error: folder.error }, folder.status);
        input.projectId = folder.project.id;
      }
      const result = await options.service.create(ownerFromPrincipal(principal), input);
      return chatJson(context, CanonicalChatRecordSchema.parse(result), 201);
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.get("/api/chats", async (context) => {
    try {
      const parsed = ChatListQuerySchema.safeParse({
        unread: context.req.query("unread"),
        limit: context.req.query("limit"),
        lifecycle: context.req.query("lifecycle"),
        projectId: context.req.query("projectId"),
        scope: context.req.query("scope"),
        cursor: context.req.query("cursor"),
      });
      if (!parsed.success) return validationError(context);
      const result = await options.service.list(
        ownerFromPrincipal(options.getPrincipal(context)),
        {
          ...(parsed.data.unread === undefined ? {} : { unreadOnly: parsed.data.unread === "true" }),
          limit: parsed.data.limit,
          ...(parsed.data.lifecycle === undefined ? {} : { lifecycle: parsed.data.lifecycle }),
          ...(parsed.data.scope === "global"
            ? { projectId: null }
            : parsed.data.projectId === undefined ? {} : { projectId: parsed.data.projectId }),
          ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
        },
      );
      return chatJson(context, CanonicalChatListResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.get("/api/chat-navigation", async (context) => {
    context.header("Cache-Control", "private, no-store");
    try {
      const { importSourceVersion: queryVersion, ...query } = context.req.query();
      const importSourceVersion = queryVersion ?? context.req.header("x-matrix-chat-import-source");
      if (!ChatImportSourceVersionSchema.safeParse(importSourceVersion).success) return validationError(context);
      const wireVersions = chatNavigationWireVersions(name => context.req.header(name));
      if (!wireVersions) return validationError(context);
      const parsed = CanonicalChatNavigationQuerySchema.safeParse(query);
      if (!parsed.success || Object.keys(context.req.query()).some(key => (context.req.queries(key)?.length ?? 0) > 1)) {
        return validationError(context);
      }
      const owner = ownerFromPrincipal(options.getPrincipal(context));
      if (!options.service.navigation) throw new Error("Navigation is unavailable");
      const result = await options.service.navigation(owner, parsed.data, wireVersions.currentAction === "1");
      const snapshot = CanonicalChatNavigationResponseSchema.safeParse(result);
      if (!snapshot.success) throw new Error("Navigation is unavailable");
      return context.json(projectChatNavigationWire(projectChatImportSource(snapshot.data, ChatImportSourceVersionSchema.parse(importSourceVersion)), wireVersions));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.get("/api/chat-navigation/page", async (context) => {
    context.header("Cache-Control", "private, no-store");
    try {
      const parsed = CanonicalChatNavigationPageQuerySchema.safeParse(context.req.query());
      if (!parsed.success || Object.keys(context.req.query()).some(key => (context.req.queries(key)?.length ?? 0) > 1)) {
        return validationError(context);
      }
      const wireVersions = chatNavigationWireVersions(name => context.req.header(name));
      if (!wireVersions) return validationError(context);
      if (!options.service.navigationPage) throw new Error("Navigation is unavailable");
      const result = await options.service.navigationPage(ownerFromPrincipal(options.getPrincipal(context)), parsed.data, wireVersions.currentAction === "1");
      return context.json(projectChatNavigationWire(CanonicalChatNavigationPageResponseSchema.parse(result), wireVersions));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.get("/api/chats/search", async (context) => {
    try {
      const parsed = ChatSearchQuerySchema.safeParse({
        query: context.req.query("query"),
        limit: context.req.query("limit"),
        cursor: context.req.query("cursor"),
        projectId: context.req.query("projectId"),
        lifecycle: context.req.query("lifecycle"),
        scope: context.req.query("scope"),
      });
      if (!parsed.success) return validationError(context);
      const result = await options.service.search(
        ownerFromPrincipal(options.getPrincipal(context)),
        {
          query: parsed.data.query,
          limit: parsed.data.limit,
          ...(parsed.data.cursor ? { cursor: parsed.data.cursor } : {}),
          ...(parsed.data.lifecycle ? { lifecycle: parsed.data.lifecycle } : {}),
          ...(parsed.data.scope === "global"
            ? { projectId: null }
            : parsed.data.projectId === undefined ? {} : { projectId: parsed.data.projectId }),
        },
      );
      return chatJson(context, CanonicalChatListResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.patch("/api/chats/:chatId/project", updateBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = CanonicalUpdateChatProjectRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.updateProject(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatRecordSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.patch("/api/chats/:chatId/lifecycle", updateBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = CanonicalUpdateChatLifecycleRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      return chatJson(context, CanonicalChatRecordSchema.parse(await options.service.updateLifecycle(
        ownerFromPrincipal(options.getPrincipal(context)), chatId, parsed.data,
      )));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post("/api/projects/:projectId/chats/archive", updateBodyLimit, async (context) => {
    try {
      const projectId = CanonicalCreateChatRequestSchema.shape.projectId.unwrap().parse(context.req.param("projectId"));
      if (!z.object({}).strict().safeParse(await context.req.json()).success) return validationError(context);
      const result = await options.service.archiveProjectChats(ownerFromPrincipal(options.getPrincipal(context)), projectId);
      const parsed = z.object({
        archivedIds: z.array(CanonicalChatIdSchema).max(10000),
        archived: z.array(z.object({ chatId: CanonicalChatIdSchema, revision: z.number().int().nonnegative() }).strict()).max(10000),
        skippedIds: z.array(CanonicalChatIdSchema).max(10000),
        archivedCount: z.number().int().nonnegative(), skippedCount: z.number().int().nonnegative(),
      }).strict().parse(result);
      return chatJson(context, parsed);
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.patch("/api/chats/:chatId/title", updateBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = z.union([CanonicalUpdateChatTitleRequestSchema, LegacyUpdateChatTitleRequestSchema]).safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const owner = ownerFromPrincipal(options.getPrincipal(context));
      const result = "expectedTitleVersion" in parsed.data
        ? await options.service.updateTitle(owner, chatId, parsed.data)
        : await options.service.updateLegacyTitle(owner, chatId, parsed.data);
      return chatJson(context, CanonicalChatRecordSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.patch("/api/chats/:chatId/read-state", updateBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = CanonicalUpdateChatReadStateRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.updateReadState(
        ownerFromPrincipal(options.getPrincipal(context)), chatId, parsed.data,
      );
      return chatJson(context, CanonicalChatRecordSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.patch("/api/chats/:chatId/user-state", updateBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = CanonicalUpdateChatUserStateRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.updateUserState(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatRecordSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post(
    "/api/chats/:chatId/runs/:runId/acknowledge",
    acknowledgementBodyLimit,
    async (context) => {
      try {
        const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
        const runId = CanonicalChatRunIdSchema.parse(context.req.param("runId"));
        const parsed = CanonicalAcknowledgeChatCompletionRequestSchema.safeParse(
          await context.req.json(),
        );
        if (!parsed.success) return validationError(context);
        const result = await options.service.acknowledgeCompletion(
          ownerFromPrincipal(options.getPrincipal(context)),
          chatId,
          runId,
        );
        return chatJson(context, CanonicalChatRecordSchema.parse(result));
      } catch (error: unknown) {
        return handleError(context, error);
      }
    },
  );

  routes.get("/api/chats/:chatId", async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = ChatDetailQuerySchema.safeParse({
        limit: context.req.query("limit"),
        cursor: context.req.query("cursor"),
      });
      if (!parsed.success) return validationError(context);
      const principal = options.getPrincipal(context);
      const result = await options.service.getDetail(
        ownerFromPrincipal(principal),
        chatId,
        parsed.data,
      );
      if (!result) return notFound(context);
      return chatJson(context, projectChatMessageResponse(
        CanonicalChatDetailResponseSchema.parse(result),
        ChatMessageWireVersionSchema.parse(context.req.query("messageVersion")),
        ChatInputWireVersionSchema.parse(context.req.query("inputVersion")),
        ChatCommandPreviewWireVersionSchema.parse(context.req.query("commandPreviewVersion")),
        ChatAssistantTextWireVersionSchema.parse(context.req.query("assistantTextVersion")),
        ChatQuestionDescriptionWireVersionSchema.parse(context.req.query("questionDescriptionVersion")),
        ChatRoutineReceiptWireVersionSchema.parse(context.req.query("routineReceiptVersion")),
        result.record.chat.ownerScope.type === "personal" && result.record.chat.collaboration?.mode !== "shared"
          && isInteractiveOwnerPrincipal(context, principal)
          ? ChatFollowUpSuggestionsVersionSchema.parse(context.req.query("followUpSuggestions")) : undefined,
      ));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.get("/api/chats/:chatId/turn-admissions/:clientRequestId", async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const clientRequestId = CanonicalChatRequestIdSchema.parse(context.req.param("clientRequestId"));
      const requestHash = z.string().regex(/^[a-f0-9]{64}$/).parse(context.req.query("requestHash"));
      if (context.req.queries("requestHash")?.length !== 1) return validationError(context);
      const owner = ownerFromPrincipal(options.getPrincipal(context));
      if (!options.service.getTurnAdmission) throw new Error("Canonical Chat admission lookup unavailable");
      const result = await options.service.getTurnAdmission(owner, chatId, clientRequestId, requestHash);
      if (!result) return notFound(context);
      return chatJson(context, projectChatMessageResponse(
        CanonicalChatTurnAdmissionResponseSchema.parse(result),
        ChatMessageWireVersionSchema.parse(context.req.query("messageVersion")),
        ChatInputWireVersionSchema.parse(context.req.query("inputVersion")),
        ChatCommandPreviewWireVersionSchema.parse(context.req.query("commandPreviewVersion")),
        ChatAssistantTextWireVersionSchema.parse(context.req.query("assistantTextVersion")),
        ChatQuestionDescriptionWireVersionSchema.parse(context.req.query("questionDescriptionVersion")),
        ChatRoutineReceiptWireVersionSchema.parse(context.req.query("routineReceiptVersion")),
      ));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post("/api/chats/:chatId/turns", turnBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const followUp = ChatFollowUpSuggestionsVersionSchema.parse(context.req.query("followUpSuggestions"));
      const parsed = CanonicalCreateChatTurnRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const principal = options.getPrincipal(context);
      const result = await options.service.admitTurn(
        principal,
        ownerFromPrincipal(principal),
        chatId,
        parsed.data,
        { ...(isInteractiveOwnerPrincipal(context, principal) ? ownerHttpInputProvenance(principal, ownerFromPrincipal(principal)) : {}),
          routineCreationProof: context.req.header(ROUTINE_CREATION_PROOF_HEADER),
          previewTurnProof: context.req.header("x-matrix-preview-drive-turn-proof"),
          routineFullAccessProof: context.req.header(ROUTINE_FULL_ACCESS_PROOF_HEADER),
          ...(followUp && isInteractiveOwnerPrincipal(context, principal) ? { followUpSuggestions: true } : {}) },
      );
      return chatJson(context, projectChatMessageResponse(
        CanonicalChatTurnAdmissionResponseSchema.parse(result),
        ChatMessageWireVersionSchema.parse(context.req.query("messageVersion")),
        ChatInputWireVersionSchema.parse(context.req.query("inputVersion")),
        ChatCommandPreviewWireVersionSchema.parse(context.req.query("commandPreviewVersion")),
        ChatAssistantTextWireVersionSchema.parse(context.req.query("assistantTextVersion")),
        ChatQuestionDescriptionWireVersionSchema.parse(context.req.query("questionDescriptionVersion")),
        ChatRoutineReceiptWireVersionSchema.parse(context.req.query("routineReceiptVersion")),
      ), 202);
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post("/api/chats/:chatId/queued-turns", turnBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = CanonicalQueueChatTurnRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const principal = options.getPrincipal(context);
      const result = await options.service.enqueueQueuedTurn(
        principal,
        ownerFromPrincipal(principal),
        chatId,
        parsed.data,
        { ...(isInteractiveOwnerPrincipal(context, principal) ? ownerHttpInputProvenance(principal, ownerFromPrincipal(principal)) : {}),
          routineCreationProof: context.req.header(ROUTINE_CREATION_PROOF_HEADER) },
      );
      return chatJson(context, CanonicalChatQueueAdmissionResponseSchema.parse(result), 201);
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.patch("/api/chats/:chatId/queued-turns/order", cancelBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const parsed = CanonicalReorderQueuedChatTurnsRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.reorderQueuedTurns(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatQueueReorderResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.patch("/api/chats/:chatId/queued-turns/:queuedTurnId", turnBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const queuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(context.req.param("queuedTurnId"));
      const parsed = CanonicalUpdateQueuedChatTurnRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.updateQueuedTurn(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        queuedTurnId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatQueueUpdateResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.delete("/api/chats/:chatId/queued-turns/:queuedTurnId", cancelBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const queuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(context.req.param("queuedTurnId"));
      const parsed = CanonicalCancelQueuedChatTurnRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.cancelQueuedTurn(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        queuedTurnId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatQueueCancellationResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post("/api/chats/:chatId/runs/:runId/steer", turnBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const runId = CanonicalChatRunIdSchema.parse(context.req.param("runId"));
      const parsed = CanonicalSteerChatRunRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.steerRun(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        runId,
        parsed.data,
      );
      return chatJson(context, projectChatMessageResponse(
        CanonicalChatRunSteeringResponseSchema.parse(result),
        ChatMessageWireVersionSchema.parse(context.req.query("messageVersion")),
        ChatInputWireVersionSchema.parse(context.req.query("inputVersion")),
        ChatCommandPreviewWireVersionSchema.parse(context.req.query("commandPreviewVersion")),
        ChatAssistantTextWireVersionSchema.parse(context.req.query("assistantTextVersion")),
        ChatQuestionDescriptionWireVersionSchema.parse(context.req.query("questionDescriptionVersion")),
        ChatRoutineReceiptWireVersionSchema.parse(context.req.query("routineReceiptVersion")),
      ));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post(
    "/api/chats/:chatId/runs/:runId/queued-turns/:queuedTurnId/steer",
    cancelBodyLimit,
    async (context) => {
      try {
        const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
        const runId = CanonicalChatRunIdSchema.parse(context.req.param("runId"));
        const queuedTurnId = CanonicalChatQueuedTurnIdSchema.parse(context.req.param("queuedTurnId"));
        const parsed = CanonicalSteerQueuedChatTurnRequestSchema.safeParse(await context.req.json());
        if (!parsed.success) return validationError(context);
        const result = await options.service.steerQueuedTurn(
          ownerFromPrincipal(options.getPrincipal(context)),
          chatId,
          runId,
          queuedTurnId,
          parsed.data,
        );
        return chatJson(context, projectChatMessageResponse(
        CanonicalChatRunSteeringResponseSchema.parse(result),
        ChatMessageWireVersionSchema.parse(context.req.query("messageVersion")),
        ChatInputWireVersionSchema.parse(context.req.query("inputVersion")),
        ChatCommandPreviewWireVersionSchema.parse(context.req.query("commandPreviewVersion")),
        ChatAssistantTextWireVersionSchema.parse(context.req.query("assistantTextVersion")),
        ChatQuestionDescriptionWireVersionSchema.parse(context.req.query("questionDescriptionVersion")),
        ChatRoutineReceiptWireVersionSchema.parse(context.req.query("routineReceiptVersion")),
      ));
      } catch (error: unknown) {
        return handleError(context, error);
      }
    },
  );

  routes.post("/api/chats/:chatId/runs/:runId/cancel", cancelBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const runId = CanonicalChatRunIdSchema.parse(context.req.param("runId"));
      const parsed = CanonicalCancelChatRunRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const principal = options.getPrincipal(context);
      const result = await options.service.cancelRun(
        ownerFromPrincipal(principal),
        chatId,
        runId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatRunCancellationResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post("/api/chats/:chatId/runs/:runId/inputs/:requestId", bodyLimit({ maxSize: 40 * 1024 }), async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const runId = CanonicalChatRunIdSchema.parse(context.req.param("runId"));
      const requestId = z.string().trim().min(1).max(128)
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/)
        .parse(context.req.param("requestId"));
      const parsed = CanonicalSubmitChatInputRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const result = await options.service.submitInput(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        runId,
        requestId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatInputSubmissionResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  const approvalPath = "/api/chats/:chatId/runs/:runId/approvals/:approvalId";
  routes.get(approvalPath, async (context) => {
    context.header("Cache-Control", "private, no-store");
    try {
      const owner = ownerFromPrincipal(options.getPrincipal(context));
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const runId = CanonicalChatRunIdSchema.parse(context.req.param("runId"));
      const approvalId = ChatApprovalIdSchema.parse(context.req.param("approvalId"));
      const outcome = await options.service.getApprovalOutcome(owner, chatId, runId, approvalId);
      return outcome ? context.json(CanonicalChatApprovalOutcomeResponseSchema.parse(outcome)) : notFound(context);
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post(approvalPath, cancelBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const runId = CanonicalChatRunIdSchema.parse(context.req.param("runId"));
      const approvalId = ChatApprovalIdSchema.parse(context.req.param("approvalId"));
      const parsed = CanonicalSubmitChatApprovalRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const proof = context.req.header("x-matrix-custom-mcp-approval-proof");
      const routineProof = context.req.header("x-matrix-routine-action-proof");
      const browserProof = context.req.header("x-matrix-browser-approval-proof");
      const result = await options.service.submitApproval(
        ownerFromPrincipal(options.getPrincipal(context)),
        chatId,
        runId,
        approvalId,
        parsed.data,
        { ...(routineProof ? { routineActionProof: routineProof } : {}), ...(proof ? { platformApprovalProof: proof } : {}), ...(browserProof ? { browserApprovalProof: browserProof } : {}) },
      );
      return chatJson(context, CanonicalChatApprovalSubmissionResponseSchema.parse(result));
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  routes.post("/api/chats/:chatId/turns/:turnId/runs", cancelBodyLimit, async (context) => {
    try {
      const chatId = CanonicalChatIdSchema.parse(context.req.param("chatId"));
      const turnId = CanonicalChatTurnIdSchema.parse(context.req.param("turnId"));
      const parsed = CanonicalRetryChatTurnRequestSchema.safeParse(await context.req.json());
      if (!parsed.success) return validationError(context);
      const principal = options.getPrincipal(context);
      const result = await options.service.retryTurn(
        principal,
        ownerFromPrincipal(principal),
        chatId,
        turnId,
        parsed.data,
      );
      return chatJson(context, CanonicalChatRunAdmissionResponseSchema.parse(result), 202);
    } catch (error: unknown) {
      return handleError(context, error);
    }
  });

  return routes;
}
