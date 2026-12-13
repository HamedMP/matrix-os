import { CanonicalDeleteArchivedChatRequestSchema } from "@matrix-os/contracts";
import { createChatNavigationService } from "./navigation-service.js";
import type { ChatNavigationReader } from "./navigation-repository.js";
import type { OwnerToolOutputProjection } from "./owner-tool-output.js";
import { LegacyUpdateChatTitleRequestSchema, type LegacyUpdateChatTitleRequest } from "@matrix-os/contracts";
import { CanonicalUpdateChatReadStateRequestSchema } from "@matrix-os/contracts";
import { CanonicalSubmitChatInputRequestSchema, type CanonicalSubmitChatInputRequest, type CanonicalChatInputSubmissionResponse } from "@matrix-os/contracts";
import { createHash, randomUUID } from "node:crypto";
import {
  WorktreeIdSchema,
  CanonicalChatApiCursorSchema,
  CANONICAL_CHAT_DETAIL_TURN_LIMIT,
  CanonicalChatDetailResponseSchema,
  CanonicalChatIdSchema,
  CanonicalChatListResponseSchema,
  CanonicalChatRecordSchema,
  CanonicalChatRequestIdSchema,
  CanonicalChatRunCancellationResponseSchema,
  CanonicalChatRunSteeringResponseSchema,
  CanonicalChatRunAdmissionResponseSchema,
  CanonicalChatQueueAdmissionResponseSchema,
  CanonicalChatQueueCancellationResponseSchema,
  CanonicalChatQueueReorderResponseSchema,
  CanonicalChatQueueUpdateResponseSchema,
  CanonicalChatRunIdSchema,
  CanonicalChatSafeErrorSchema,
  CanonicalChatTurnAdmissionResponseSchema,
  CanonicalCreateChatTurnRequestSchema,
  CanonicalQueueChatTurnRequestSchema,
  CanonicalCancelQueuedChatTurnRequestSchema,
  CanonicalReorderQueuedChatTurnsRequestSchema,
  CanonicalUpdateQueuedChatTurnRequestSchema,
  CanonicalSteerQueuedChatTurnRequestSchema,
  CanonicalRetryChatTurnRequestSchema,
  CanonicalSubmitChatApprovalRequestSchema,
  CanonicalSteerChatRunRequestSchema,
  CanonicalUpdateChatProjectRequestSchema,
  CanonicalUpdateChatTitleRequestSchema,
  CanonicalUpdateChatUserStateRequestSchema,
  CanonicalCreateChatRequestSchema,
  type CanonicalChatDetailResponse,
  type CanonicalChatListResponse,
  type CanonicalChatRecord,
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
  type CanonicalRetryChatTurnRequest,
  type CanonicalSubmitChatApprovalRequest,
  type CanonicalSteerChatRunRequest,
  type CanonicalChatApprovalSubmissionResponse,
  type CanonicalUpdateChatProjectRequest,
  type CanonicalUpdateChatTitleRequest,
  type CanonicalUpdateChatUserStateRequest,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { ChatOwner } from "./records.js";
import type { ChatRepository } from "./repository.js";
import type { CanonicalChatRouteService } from "./routes.js";
import type { RequestPrincipal } from "../request-principal.js";
import { ChatExecutionRootError, type ChatExecutionRootResolver } from "./execution-root.js";
import { CanonicalChatOrchestrationError, type CanonicalChatOrchestrator } from "./orchestrator.js";
import type { ProjectChatAssignmentCoordinator } from "../collaboration/project-chat-assignment.js";

const CursorEnvelopeSchema = z.discriminatedUnion("kind", [
  z.object({
    version: z.literal(2),
    kind: z.literal("list"),
    activityAt: z.iso.datetime({ offset: true }),
    chatId: CanonicalChatIdSchema,
  }).strict(),
  z.object({
    version: z.literal(1),
    kind: z.literal("search"),
    updatedAt: z.iso.datetime({ offset: true }),
    chatId: CanonicalChatIdSchema,
    queryKey: z.string().length(43),
  }).strict(),
  z.object({
    version: z.literal(1),
    kind: z.literal("messages"),
    chatId: CanonicalChatIdSchema,
    beforeSeq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  }).strict(),
]);

type CursorEnvelope = z.infer<typeof CursorEnvelopeSchema>;
type ChatServiceRepository = Pick<ChatRepository,
  | "create"
  | "rename"
  | "update"
  | "archiveProjectChats"
  | "updateReadState"
  | "updateUserState"
  | "acknowledgeCompletion"
  | "hardDelete"
  | "list"
  | "search"
  | "getDetailPage"
  | "getApprovalOutcome"
  | "cancelQueuedTurn"
  | "reorderQueuedTurns"
  | "updateQueuedTurn"
> & Partial<Pick<ChatRepository, "findTurnAdmission">>;

function encodeCursor(value: CursorEnvelope): string {
  return CanonicalChatApiCursorSchema.parse(
    `chatcur_${Buffer.from(JSON.stringify(value), "utf8").toString("base64url")}`,
  );
}

function decodeCursor(value: string): CursorEnvelope {
  const parsed = CanonicalChatApiCursorSchema.parse(value);
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(parsed.slice("chatcur_".length), "base64url").toString("utf8"));
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    decoded = undefined;
  }
  return CursorEnvelopeSchema.parse(
    decoded,
  );
}

function decodeListCursor(value: string) {
  const cursor = decodeCursor(value);
  z.literal("list").parse(cursor.kind);
  if (cursor.kind !== "list") throw new Error("Invalid Chat list cursor");
  return { activityAt: cursor.activityAt, chatId: cursor.chatId };
}

function searchQueryKey(input: { query: string; lifecycle?: string; projectId?: string | null }): string {
  return createHash("sha256").update(JSON.stringify([
    input.query.trim(), input.lifecycle ?? null, input.projectId === undefined ? "all" : input.projectId,
  ])).digest("base64url");
}

function decodeSearchCursor(value: string, queryKey: string) {
  const cursor = decodeCursor(value);
  if (cursor.kind !== "search" || cursor.queryKey !== queryKey) {
    throw new z.ZodError([{ code: "custom", path: ["cursor"], message: "Invalid search cursor" }]);
  }
  return { updatedAt: cursor.updatedAt, chatId: cursor.chatId };
}

function decodeMessageCursor(value: string, chatId: string): number {
  const cursor = decodeCursor(value);
  z.literal("messages").parse(cursor.kind);
  if (cursor.kind !== "messages") throw new Error("Invalid Chat message cursor");
  z.literal(chatId).parse(cursor.chatId);
  return cursor.beforeSeq;
}

export function createCanonicalChatService(
  repository: ChatServiceRepository,
  options: {
    orchestrator?: Pick<CanonicalChatOrchestrator,
      "admitTurn" | "enqueueQueuedTurn" | "steerRun" | "steerQueuedTurn" | "cancelRun" | "submitInput" | "submitApproval" | "retryTurn" | "reconcileActiveRuns"
    >;
    navigation?: ChatNavigationReader;
    projectOwnerToolOutput?: OwnerToolOutputProjection;
    executionRoots?: Pick<ChatExecutionRootResolver, "resolve">;
    collaborationGuard?: {
      assertPersonalExecutionAllowed(owner: ChatOwner, chatId: string): Promise<void>;
    };
    projectAssignments?: ProjectChatAssignmentCoordinator;
  } = {},
): CanonicalChatRouteService {
  const assertPersonalExecutionAllowed = async (owner: ChatOwner, chatId: string): Promise<void> => {
    if (!options.collaborationGuard) return;
    try {
      await options.collaborationGuard.assertPersonalExecutionAllowed(owner, chatId);
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "shared_execution_disabled")) throw error;
      throw new CanonicalChatOrchestrationError(CanonicalChatSafeErrorSchema.parse({
        code: "capability_mismatch",
        safeMessage: "AI is unavailable while this shared Chat is in discussion-only mode.",
        retryable: false,
      }), 409);
    }
  };
  return {
    navigation: createChatNavigationService({ navigation: options.navigation }),
    ...(options.navigation ? { navigationPage: (owner, input) => options.navigation!.page(owner, input) } : {}),
    /** `server` carries gateway-only settings that no client request can supply. */
    async create(owner: ChatOwner, input: CanonicalCreateChatRequest, server?: { defaultWorktreeId?: string; ticket?: unknown }): Promise<CanonicalChatRecord> {
      const request = CanonicalCreateChatRequestSchema.parse(input);
      const defaultWorktreeId = server?.defaultWorktreeId === undefined ? undefined : WorktreeIdSchema.parse(server.defaultWorktreeId);
      if (defaultWorktreeId !== undefined && request.projectId === undefined) {
        throw new CanonicalChatOrchestrationError(CanonicalChatSafeErrorSchema.parse({
          code: "project_required", safeMessage: "A worktree Chat needs a Project.", retryable: false,
        }), 400);
      }
      const create = (target: Pick<ChatRepository, "create">) => target.create(owner, {
        id: CanonicalChatIdSchema.parse(`chat_${randomUUID().replaceAll("-", "")}`),
        clientRequestId: request.clientRequestId,
        title: request.title ?? "New chat",
        ...(request.projectId === undefined ? {} : { projectId: request.projectId }),
        ...(request.currentSelection === undefined ? {} : { currentSelection: request.currentSelection }),
        ...(defaultWorktreeId === undefined ? {} : { defaultWorktreeId }),
        ...(server?.ticket === undefined ? {} : { ticket: server.ticket }),
      });
      const created = options.projectAssignments
        ? await options.projectAssignments.run(owner, create)
        : await create(repository);
      return CanonicalChatRecordSchema.parse(created);
    },

    async updateProject(
      owner: ChatOwner,
      chatId: string,
      input: CanonicalUpdateChatProjectRequest,
    ): Promise<CanonicalChatRecord> {
      const request = CanonicalUpdateChatProjectRequestSchema.parse(input);
      if (request.projectId !== null) {
        if (!options.executionRoots) {
          throw new CanonicalChatOrchestrationError(CanonicalChatSafeErrorSchema.parse({
            code: "project_unavailable",
            safeMessage: "The Project workspace is unavailable.",
            retryable: true,
            recoveryActions: ["retry"],
          }), 503);
        }
        try {
          await options.executionRoots.resolve(owner, {
            kind: "project",
            projectId: request.projectId,
          });
        } catch (error: unknown) {
          if (!(error instanceof ChatExecutionRootError)) throw error;
          const retryable = error.code === "validation_unavailable";
          throw new CanonicalChatOrchestrationError(CanonicalChatSafeErrorSchema.parse({
            code: "project_unavailable",
            safeMessage: "The Project workspace is unavailable.",
            retryable,
            ...(retryable ? { recoveryActions: ["retry"] as const } : {}),
          }), retryable ? 503 : 409);
        }
      }
      const update = (target: Pick<ChatRepository, "update">) => target.update(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        request,
      );
      return CanonicalChatRecordSchema.parse(options.projectAssignments
        ? await options.projectAssignments.run(owner, update)
        : await update(repository));
    },

    async updateLifecycle(owner, chatId, input): Promise<CanonicalChatRecord> {
      return CanonicalChatRecordSchema.parse(await repository.update(owner, CanonicalChatIdSchema.parse(chatId), input));
    },

    async archiveProjectChats(owner, projectId) {
      return repository.archiveProjectChats(owner, projectId);
    },

    async updateTitle(
      owner: ChatOwner,
      chatId: string,
      input: CanonicalUpdateChatTitleRequest,
    ): Promise<CanonicalChatRecord> {
      return CanonicalChatRecordSchema.parse(await repository.rename(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        CanonicalUpdateChatTitleRequestSchema.parse(input),
      ));
    },

    async updateLegacyTitle(owner: ChatOwner, chatId: string, input: LegacyUpdateChatTitleRequest): Promise<CanonicalChatRecord> {
      return CanonicalChatRecordSchema.parse(await repository.update(
        owner, CanonicalChatIdSchema.parse(chatId), LegacyUpdateChatTitleRequestSchema.parse(input),
      ));
    },

    async updateReadState(owner, chatId, input): Promise<CanonicalChatRecord> {
      return CanonicalChatRecordSchema.parse(await repository.updateReadState(
        owner, CanonicalChatIdSchema.parse(chatId), CanonicalUpdateChatReadStateRequestSchema.parse(input),
      ));
    },

    async updateUserState(
      owner: ChatOwner,
      chatId: string,
      input: CanonicalUpdateChatUserStateRequest,
    ): Promise<CanonicalChatRecord> {
      return CanonicalChatRecordSchema.parse(await repository.updateUserState(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        CanonicalUpdateChatUserStateRequestSchema.parse(input),
      ));
    },

    async acknowledgeCompletion(owner, chatId, runId): Promise<CanonicalChatRecord> {
      return CanonicalChatRecordSchema.parse(await repository.acknowledgeCompletion(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        CanonicalChatRunIdSchema.parse(runId),
      ));
    },

    async delete(owner, chatId, clientRequestId, archivedRevision) {
      return repository.hardDelete(owner, {
        chatId: CanonicalChatIdSchema.parse(chatId),
        clientRequestId: z.string().trim().min(1).max(128).parse(clientRequestId),
        ...(archivedRevision === undefined ? {} : { archivedRevision: CanonicalDeleteArchivedChatRequestSchema.shape.baseRevision.parse(archivedRevision) }),
      });
    },

    async list(owner, input): Promise<CanonicalChatListResponse> {
      await options.orchestrator?.reconcileActiveRuns(owner);
      const page = await repository.list(owner, {
        ...(input.unreadOnly === undefined ? {} : { unreadOnly: input.unreadOnly }),
        limit: input.limit,
        ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        ...(input.cursor === undefined ? {} : { cursor: decodeListCursor(input.cursor) }),
      });
      return CanonicalChatListResponseSchema.parse({
        items: page.items,
        ...(page.nextCursor === undefined ? {} : {
          nextCursor: encodeCursor({
            version: 2,
            kind: "list",
            activityAt: page.nextCursor.activityAt,
            chatId: page.nextCursor.chatId,
          }),
        }),
      });
    },

    async search(owner, input): Promise<CanonicalChatListResponse> {
      await options.orchestrator?.reconcileActiveRuns(owner);
      const queryKey = searchQueryKey(input);
      const rows = await repository.search(
        owner,
        input.query,
        input.limit + 1,
        input.projectId,
        input.lifecycle,
        input.cursor ? decodeSearchCursor(input.cursor, queryKey) : undefined,
      );
      const items = rows.slice(0, input.limit);
      const last = rows.length > input.limit ? items.at(-1) : undefined;
      return CanonicalChatListResponseSchema.parse({
        items,
        ...(last ? { nextCursor: encodeCursor({
          version: 1, kind: "search", updatedAt: last.chat.updatedAt,
          chatId: last.chat.id, queryKey,
        }) } : {}),
      });
    },

    async getDetail(owner, chatId, input): Promise<CanonicalChatDetailResponse | null> {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      await options.orchestrator?.reconcileActiveRuns(owner);
      const page = await repository.getDetailPage(owner, parsedChatId, {
        limit: input.limit,
        turnLimit: CANONICAL_CHAT_DETAIL_TURN_LIMIT,
        ...(input.cursor === undefined ? {} : {
          beforeSeq: decodeMessageCursor(input.cursor, parsedChatId),
        }),
      });
      if (!page) return null;
      const projected = options.projectOwnerToolOutput?.(owner, page) ?? page;
      return CanonicalChatDetailResponseSchema.parse({
        record: projected.record,
        messages: projected.messages,
        turns: projected.turns,
        runs: projected.runs,
        activities: projected.activities,
        queuedTurns: projected.queuedTurns,
        terminalSessionIds: projected.terminalSessionIds,
        ...(page.nextBeforeSeq === undefined ? {} : {
          nextCursor: encodeCursor({
            version: 1,
            kind: "messages",
            chatId: parsedChatId,
            beforeSeq: page.nextBeforeSeq,
          }),
        }),
      });
    },

    getApprovalOutcome: (owner, chatId, runId, approvalId) => repository.getApprovalOutcome(owner, chatId, runId, approvalId),

    async getTurnAdmission(owner, chatId, clientRequestId, requestHash) {
      const parsedChatId = CanonicalChatIdSchema.parse(chatId);
      const parsedRequestId = CanonicalChatRequestIdSchema.parse(clientRequestId);
      const parsedHash = z.string().regex(/^[a-f0-9]{64}$/).parse(requestHash);
      if (!repository.findTurnAdmission) throw new Error("Canonical Chat admission lookup unavailable");
      // This acknowledges durable work only: mutable execution dependencies must
      // never be reconciled, revalidated, or dispatched by recovery reads.
      const admitted = await repository.findTurnAdmission(owner, parsedChatId, parsedRequestId, parsedHash);
      return admitted ? CanonicalChatTurnAdmissionResponseSchema.parse({
        record: admitted.chat, message: admitted.message, turn: admitted.turn,
        run: admitted.run, admission: "already_accepted",
      }) : null;
    },

    async admitTurn(
      principal: RequestPrincipal,
      owner: ChatOwner,
      chatId: string,
      input: CanonicalCreateChatTurnRequest,
      provenance?: import("./turn-admission.js").CanonicalTurnProvenance,
    ): Promise<CanonicalChatTurnAdmissionResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return CanonicalChatTurnAdmissionResponseSchema.parse(await options.orchestrator.admitTurn(
        principal,
        owner,
        CanonicalChatIdSchema.parse(chatId),
        CanonicalCreateChatTurnRequestSchema.parse(input),
        provenance,
      ));
    },

    async enqueueQueuedTurn(
      principal: RequestPrincipal,
      owner: ChatOwner,
      chatId: string,
      input: CanonicalQueueChatTurnRequest,
      provenance?: import("./turn-admission.js").CanonicalTurnProvenance,
    ): Promise<CanonicalChatQueueAdmissionResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return CanonicalChatQueueAdmissionResponseSchema.parse(
        await options.orchestrator.enqueueQueuedTurn(
          principal,
          owner,
          CanonicalChatIdSchema.parse(chatId),
          CanonicalQueueChatTurnRequestSchema.parse(input),
          provenance,
        ),
      );
    },

    async cancelQueuedTurn(
      owner: ChatOwner,
      chatId: string,
      queuedTurnId: string,
      input: CanonicalCancelQueuedChatTurnRequest,
    ): Promise<CanonicalChatQueueCancellationResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      const request = CanonicalCancelQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueCancellationResponseSchema.parse(
        await repository.cancelQueuedTurn(owner, {
          chatId: CanonicalChatIdSchema.parse(chatId),
          queuedTurnId,
          clientRequestId: request.clientRequestId,
          baseRevision: request.baseRevision,
          cancelledAt: new Date().toISOString(),
        }),
      );
    },

    async reorderQueuedTurns(
      owner: ChatOwner,
      chatId: string,
      input: CanonicalReorderQueuedChatTurnsRequest,
    ): Promise<CanonicalChatQueueReorderResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      const request = CanonicalReorderQueuedChatTurnsRequestSchema.parse(input);
      return CanonicalChatQueueReorderResponseSchema.parse(
        await repository.reorderQueuedTurns(owner, {
          chatId: CanonicalChatIdSchema.parse(chatId),
          clientRequestId: request.clientRequestId,
          baseRevision: request.baseRevision,
          queuedTurnIds: request.queuedTurnIds,
          reorderedAt: new Date().toISOString(),
        }),
      );
    },

    async updateQueuedTurn(
      owner: ChatOwner,
      chatId: string,
      queuedTurnId: string,
      input: CanonicalUpdateQueuedChatTurnRequest,
    ): Promise<CanonicalChatQueueUpdateResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      const request = CanonicalUpdateQueuedChatTurnRequestSchema.parse(input);
      return CanonicalChatQueueUpdateResponseSchema.parse(await repository.updateQueuedTurn(owner, {
        chatId: CanonicalChatIdSchema.parse(chatId),
        queuedTurnId,
        clientRequestId: request.clientRequestId,
        baseRevision: request.baseRevision,
        parts: request.parts,
        updatedAt: new Date().toISOString(),
      }));
    },

    async cancelRun(
      owner: ChatOwner,
      chatId: string,
      runId: string,
      _input: CanonicalCancelChatRunRequest,
    ): Promise<CanonicalChatRunCancellationResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return CanonicalChatRunCancellationResponseSchema.parse(
        await options.orchestrator.cancelRun(owner, CanonicalChatIdSchema.parse(chatId), runId),
      );
    },

    async steerRun(
      owner: ChatOwner,
      chatId: string,
      runId: string,
      input: CanonicalSteerChatRunRequest,
    ): Promise<CanonicalChatRunSteeringResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return CanonicalChatRunSteeringResponseSchema.parse(await options.orchestrator.steerRun(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        CanonicalChatRunIdSchema.parse(runId),
        CanonicalSteerChatRunRequestSchema.parse(input),
      ));
    },

    async steerQueuedTurn(
      owner: ChatOwner,
      chatId: string,
      runId: string,
      queuedTurnId: string,
      input: CanonicalSteerQueuedChatTurnRequest,
    ): Promise<CanonicalChatRunSteeringResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return CanonicalChatRunSteeringResponseSchema.parse(await options.orchestrator.steerQueuedTurn(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        CanonicalChatRunIdSchema.parse(runId),
        queuedTurnId,
        CanonicalSteerQueuedChatTurnRequestSchema.parse(input),
      ));
    },

    async submitInput(
      owner: ChatOwner,
      chatId: string,
      runId: string,
      requestId: string,
      input: CanonicalSubmitChatInputRequest,
    ): Promise<CanonicalChatInputSubmissionResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return options.orchestrator.submitInput(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        runId,
        requestId,
        CanonicalSubmitChatInputRequestSchema.parse(input),
      );
    },

    async submitApproval(
      owner: ChatOwner,
      chatId: string,
      runId: string,
      approvalId: string,
      input: CanonicalSubmitChatApprovalRequest,
      provenance?: Parameters<CanonicalChatRouteService["submitApproval"]>[5],
    ): Promise<CanonicalChatApprovalSubmissionResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return options.orchestrator.submitApproval(
        owner,
        CanonicalChatIdSchema.parse(chatId),
        runId,
        approvalId,
        CanonicalSubmitChatApprovalRequestSchema.parse(input),
        provenance,
      );
    },

    async retryTurn(
      principal: RequestPrincipal,
      owner: ChatOwner,
      chatId: string,
      turnId: string,
      input: CanonicalRetryChatTurnRequest,
    ): Promise<CanonicalChatRunAdmissionResponse> {
      await assertPersonalExecutionAllowed(owner, chatId);
      if (!options.orchestrator) throw new Error("Canonical Chat orchestration unavailable");
      return CanonicalChatRunAdmissionResponseSchema.parse(await options.orchestrator.retryTurn(
        principal,
        owner,
        CanonicalChatIdSchema.parse(chatId),
        turnId,
        CanonicalRetryChatTurnRequestSchema.parse(input),
      ));
    },
  };
}

export function createUnavailableCanonicalChatService(): CanonicalChatRouteService {
  const unavailable = async (): Promise<never> => {
    const error = new Error("Canonical Chat repository unavailable");
    error.name = "CanonicalChatServiceUnavailableError";
    throw error;
  };
  return {
    create: unavailable,
    updateProject: unavailable,
    updateLifecycle: unavailable,
    archiveProjectChats: unavailable,
    updateTitle: unavailable,
    updateLegacyTitle: unavailable,
    updateReadState: unavailable,
    updateUserState: unavailable,
    acknowledgeCompletion: unavailable,
    delete: unavailable,
    list: unavailable,
    search: unavailable,
    getDetail: unavailable,
    getApprovalOutcome: unavailable,
    getTurnAdmission: unavailable,
    admitTurn: unavailable,
    enqueueQueuedTurn: unavailable,
    cancelQueuedTurn: unavailable,
    reorderQueuedTurns: unavailable,
    updateQueuedTurn: unavailable,
    steerQueuedTurn: unavailable,
    steerRun: unavailable,
    cancelRun: unavailable,
    submitInput: unavailable,
    submitApproval: unavailable,
    retryTurn: unavailable,
  };
}
