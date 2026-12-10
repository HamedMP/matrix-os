import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import type { CanonicalChatMessage } from "@matrix-os/contracts";
import { registerOperationHandler } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { isRoutineDirectChatId } from "../bots/routine-direct-chat-identity.js";
import { CanonicalChatOrchestrationError, mapRepositoryError } from "./orchestration-errors.js";
import type { ChatOwner } from "./records.js";
import type { CanonicalChatRouteService } from "./routes.js";

type ChatReadService = Pick<CanonicalChatRouteService, "list" | "search" | "getDetail">;
type AppOsChatCode = "invalid_request" | "not_found" | "conflict" | "unavailable";

const STATUS_CODE: Record<CanonicalChatOrchestrationError["status"], AppOsChatCode> = {
  400: "invalid_request", 404: "not_found", 409: "conflict", 503: "unavailable",
};

function ownerOf(principal: RequestPrincipal): ChatOwner {
  return { type: "personal", ownerId: principal.userId };
}

function failureCode(error: unknown): AppOsChatCode {
  if (error instanceof CanonicalChatOrchestrationError) return STATUS_CODE[error.status];
  try {
    mapRepositoryError(error);
  } catch (mapped: unknown) {
    if (mapped instanceof CanonicalChatOrchestrationError) return STATUS_CODE[mapped.status];
  }
  // A cursor or id the service rejects (Zod) is the caller's input, never a server fault.
  if (typeof error === "object" && error !== null && "issues" in error) return "invalid_request";
  console.warn("[chat/operations] Chat read failed:", error instanceof Error ? error.name : "UnknownError");
  return "unavailable";
}

async function run(operation: () => Promise<unknown>): Promise<AppOsCallReply> {
  try {
    return { ok: true, result: await operation() };
  } catch (error: unknown) {
    return appOsFailure(failureCode(error));
  }
}

/** The text of committed user and assistant messages; tool, attachment and system parts stay private. */
function publicMessages(messages: readonly CanonicalChatMessage[]) {
  return messages.flatMap((message) => {
    if (message.state !== "committed" || (message.role !== "user" && message.role !== "assistant")) return [];
    const text = message.parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n\n");
    return text.trim() ? [{ id: message.id, seq: message.seq, role: message.role, text, createdAt: message.createdAt }] : [];
  });
}

/**
 * Serves `chats.list`, `chats.search` and `chats.get` (public-api/domains/chats.ts) over the
 * service behind `/api/chats`, for the calling principal's own Chats exactly like those routes.
 * The dispatcher has already checked `chats.read` and validated the input; its output schema
 * projects each record to the public fields. Returns a release for gateway shutdown.
 */
export function registerChatOperations(deps: { service: ChatReadService }): () => void {
  const { service } = deps;
  const releases = [
    registerOperationHandler("chats.list", (principal, input) => run(() => service.list(ownerOf(principal), {
      limit: input.limit,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    }))),
    registerOperationHandler("chats.search", (principal, input) => run(() => service.search(ownerOf(principal), {
      query: input.query,
      limit: input.limit,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.lifecycle === undefined ? {} : { lifecycle: input.lifecycle }),
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    }))),
    registerOperationHandler("chats.get", async (principal, input) => {
      // Scheduler backing Chats stay private, as the `/api/chats/:chatId` fence keeps them.
      if (isRoutineDirectChatId(input.chatId)) return appOsFailure("not_found");
      try {
        const detail = await service.getDetail(ownerOf(principal), input.chatId, {
          limit: input.limit,
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        });
        if (!detail) return appOsFailure("not_found");
        return {
          ok: true,
          result: {
            record: detail.record,
            messages: publicMessages(detail.messages),
            ...(detail.nextCursor === undefined ? {} : { nextCursor: detail.nextCursor }),
          },
        };
      } catch (error: unknown) {
        return appOsFailure(failureCode(error));
      }
    }),
  ];
  return () => {
    for (const release of releases) release();
  };
}
