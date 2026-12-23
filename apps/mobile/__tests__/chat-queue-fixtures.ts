import {
  CanonicalChatDetailResponseSchema,
  CanonicalChatQueuedTurnSchema,
  type CanonicalChatDetailResponse,
  type CanonicalChatQueuedTurn,
} from "@matrix-os/contracts";

/** Queue fixtures are parsed by the real contract, so a test cannot use a shape the server never sends. */
export const at = "2026-12-23T09:00:00.000Z";
export const selection = { instanceId: "codex_fixture", model: "gpt-5.6-sol" };
export const turnModes = { interactionMode: "default", permissionMode: "supervised" };

export function queuedTurn(id: string, position: number, text: string, extra: Record<string, unknown> = {}): CanonicalChatQueuedTurn {
  return CanonicalChatQueuedTurnSchema.parse({
    id: `qturn_${id}`, chatId: "chat_one", clientRequestId: `req_${id}`, position,
    parts: [{ type: "text", text }], selection, ...turnModes, createdAt: at, updatedAt: at, ...extra,
  });
}

interface DetailOptions {
  chatId?: string;
  revision?: number;
  /** The status of the chat's only run. */
  status?: string;
  steering?: "none" | "same_run";
  runContext?: Record<string, unknown>;
  runId?: string;
  turnId?: string;
  turnRequestId?: string;
  queuedTurns?: CanonicalChatQueuedTurn[];
  steered?: Record<string, unknown>[];
}

export function steeredMessage(text: string, extra: Record<string, unknown> = {}) {
  return {
    id: "msg_steered", chatId: "chat_one", seq: 2, role: "user", state: "committed", turnId: "cturn_one", runId: "run_one",
    parts: [{ type: "text", text }], createdAt: at, ...extra,
  };
}

/** A chat with one turn, whose run is still working unless `status` says otherwise. */
export function chatDetail({
  chatId = "chat_one", revision = 7, status = "running", steering = "same_run", runContext, runId = "run_one",
  turnId = "cturn_one", turnRequestId = "req_first", queuedTurns = [], steered = [],
}: DetailOptions = {}): CanonicalChatDetailResponse {
  const finished = ["completed", "failed", "aborted"].includes(status);
  return CanonicalChatDetailResponseSchema.parse({
    record: {
      chat: {
        id: chatId, ownerScope: { type: "personal", ownerId: "user_a" }, title: "Trip plan", lifecycle: "active",
        attention: "none", revision, messageCount: 1 + steered.length, currentSelection: selection, createdAt: at, updatedAt: at,
      },
    },
    messages: [
      { id: "msg_first", chatId, seq: 1, role: "user", state: "committed", turnId, parts: [{ type: "text", text: "Plan a trip" }], createdAt: at },
      ...steered,
    ],
    turns: [{
      id: turnId, chatId, clientRequestId: turnRequestId, baseMessageSeq: 0, inputMessageId: "msg_first",
      status: finished ? status : "running", createdAt: at, updatedAt: at,
    }],
    queuedTurns: queuedTurns.map((turn) => ({ ...turn, chatId })),
    runs: [{
      id: runId, chatId, turnId, attempt: 1, driverKind: "codex", instanceId: selection.instanceId, selection, ...turnModes,
      status, ...(finished ? { outcome: status, completedAt: at } : {}), startedAt: at, historyBoundarySeq: 0,
      ...(runContext ? { context: { version: 1, requestHash: "a".repeat(64), chats: [], ...runContext } } : {}),
      capabilitySnapshot: {
        revision: "catalog_fixture_1", rootChat: true, attachments: [], resources: [], tools: [], approvals: true, userInput: true,
        resume: true, cancellation: true, steering, worktrees: "optional", interactionModes: ["default"], permissionModes: ["supervised"],
      },
      createdAt: at, updatedAt: at,
    }],
    activities: [],
  });
}
