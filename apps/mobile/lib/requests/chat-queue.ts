import {
  CanonicalCancelQueuedChatTurnRequestSchema,
  CanonicalChatIdSchema,
  CanonicalChatQueueAdmissionResponseSchema,
  CanonicalChatQueueCancellationResponseSchema,
  CanonicalChatQueuedTurnIdSchema,
  CanonicalChatQueueReorderResponseSchema,
  CanonicalChatQueueUpdateResponseSchema,
  CanonicalChatRunIdSchema,
  CanonicalChatRunSteeringResponseSchema,
  CanonicalQueueChatTurnRequestSchema,
  CanonicalReorderQueuedChatTurnsRequestSchema,
  CanonicalSteerChatRunRequestSchema,
  CanonicalSteerQueuedChatTurnRequestSchema,
  CanonicalUpdateQueuedChatTurnRequestSchema,
  chatMessageVersionUrl,
  type CanonicalCancelQueuedChatTurnRequest,
  type CanonicalChatRunSteeringResponse,
  type CanonicalQueueChatTurnRequest,
  type CanonicalReorderQueuedChatTurnsRequest,
  type CanonicalSteerChatRunRequest,
  type CanonicalSteerQueuedChatTurnRequest,
  type CanonicalUpdateQueuedChatTurnRequest,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

import { gatewayRequestUrl } from "./answers";
import { AuthenticatedRequestError, fetchAuthenticatedJson, fetchAuthenticatedResponse, type RequestToken } from "./http";

const QUEUE_ERROR = "The message could not be queued. Try again.";
const UPDATE_ERROR = "The queued message could not be saved. Try again.";
const REORDER_ERROR = "The queue order could not be saved. Try again.";
const DELETE_ERROR = "The queued message could not be deleted. Try again.";
const STEER_ERROR = "The message could not be added to this run.";

/**
 * The computer says the agent did not get the message, and that this request
 * id is spent. Any other 503 leaves open whether it arrived.
 */
export class SteerNotDeliveredError extends AuthenticatedRequestError {
  constructor() {
    super(STEER_ERROR, 503);
    this.name = "SteerNotDeliveredError";
  }
}

const NotDeliveredSchema = z.looseObject({
  error: z.looseObject({ code: z.literal("run_unavailable"), retryable: z.literal(true) }),
});

interface Schema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/**
 * The address under a chat and the JSON to send there, or a rejection with
 * `errorMessage` when the server would refuse an id or the body.
 */
function chatRequest<T>(
  gatewayUrl: string,
  errorMessage: string,
  path: readonly (string | { schema: Schema<string>; id: string })[],
  schema: Schema<T>,
  input: T,
): { url: string; headers: Record<string, string>; body: string } {
  const segments = path.map((segment) => {
    if (typeof segment === "string") return segment;
    const parsed = segment.schema.safeParse(segment.id);
    return parsed.success ? encodeURIComponent(parsed.data) : null;
  });
  const body = schema.safeParse(input);
  const url = body.success && !segments.includes(null)
    ? gatewayRequestUrl(gatewayUrl, `/api/chats/${segments.join("/")}`)
    : null;
  if (!url || !body.success) throw new AuthenticatedRequestError(errorMessage, 400);
  return { url, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body.data) };
}

const chatSegment = (id: string) => ({ schema: CanonicalChatIdSchema, id });
const runSegment = (id: string) => ({ schema: CanonicalChatRunIdSchema, id });
const queuedTurnSegment = (id: string) => ({ schema: CanonicalChatQueuedTurnIdSchema, id });

/** Holds a message for the chat's next turn. The server answers a repeat under the same `clientRequestId` with the first one. */
export async function queueChatTurn(token: RequestToken, gatewayUrl: string, chatId: string, input: CanonicalQueueChatTurnRequest) {
  return fetchAuthenticatedJson({
    ...chatRequest(gatewayUrl, QUEUE_ERROR, [chatSegment(chatId), "queued-turns"], CanonicalQueueChatTurnRequestSchema, input),
    method: "POST", token, schema: CanonicalChatQueueAdmissionResponseSchema, errorMessage: QUEUE_ERROR,
  });
}

/** Changes what a queued message says. Refused with 409 when the chat has moved past `baseRevision`. */
export async function updateQueuedTurn(
  token: RequestToken, gatewayUrl: string, chatId: string, queuedTurnId: string, input: CanonicalUpdateQueuedChatTurnRequest,
) {
  return fetchAuthenticatedJson({
    ...chatRequest(gatewayUrl, UPDATE_ERROR, [chatSegment(chatId), "queued-turns", queuedTurnSegment(queuedTurnId)],
      CanonicalUpdateQueuedChatTurnRequestSchema, input),
    method: "PATCH", token, schema: CanonicalChatQueueUpdateResponseSchema, errorMessage: UPDATE_ERROR,
  });
}

/** Puts the whole queue in this order. Refused with 409 when the chat has moved on or an id is missing. */
export async function reorderQueuedTurns(
  token: RequestToken, gatewayUrl: string, chatId: string, input: CanonicalReorderQueuedChatTurnsRequest,
) {
  return fetchAuthenticatedJson({
    ...chatRequest(gatewayUrl, REORDER_ERROR, [chatSegment(chatId), "queued-turns", "order"],
      CanonicalReorderQueuedChatTurnsRequestSchema, input),
    method: "PATCH", token, schema: CanonicalChatQueueReorderResponseSchema, errorMessage: REORDER_ERROR,
  });
}

/** Takes a message out of the queue. Refused with 409 when the chat has moved on or the message has started. */
export async function deleteQueuedTurn(
  token: RequestToken, gatewayUrl: string, chatId: string, queuedTurnId: string, input: CanonicalCancelQueuedChatTurnRequest,
) {
  return fetchAuthenticatedJson({
    ...chatRequest(gatewayUrl, DELETE_ERROR, [chatSegment(chatId), "queued-turns", queuedTurnSegment(queuedTurnId)],
      CanonicalCancelQueuedChatTurnRequestSchema, input),
    method: "DELETE", token, schema: CanonicalChatQueueCancellationResponseSchema, errorMessage: DELETE_ERROR,
  });
}

/** Asks for the message back at the versions the chat itself is read at. */
async function fetchSteering(token: RequestToken, request: ReturnType<typeof chatRequest>): Promise<CanonicalChatRunSteeringResponse> {
  // An error thrown while the answer is read comes out as a generic one, so the refusal is told apart out here.
  const answer = await fetchAuthenticatedResponse(
    { ...request, url: chatMessageVersionUrl(request.url, true), method: "POST", token, errorMessage: STEER_ERROR, expectedStatuses: [503] },
    async (response) => {
      if (response.ok) return CanonicalChatRunSteeringResponseSchema.parse(await response.json());
      return NotDeliveredSchema.safeParse(await response.json()).success ? "not_delivered" : "unconfirmed";
    },
  );
  if (answer === "not_delivered") throw new SteerNotDeliveredError();
  if (answer === "unconfirmed") throw new AuthenticatedRequestError(STEER_ERROR, 503);
  return answer;
}

/** Adds a message to the run that is working now. */
export async function steerChatRun(
  token: RequestToken, gatewayUrl: string, chatId: string, runId: string, input: CanonicalSteerChatRunRequest,
) {
  return fetchSteering(token, chatRequest(gatewayUrl, STEER_ERROR, [chatSegment(chatId), "runs", runSegment(runId), "steer"],
    CanonicalSteerChatRunRequestSchema, input));
}

/** Moves a queued message into the run that is working now. */
export async function steerQueuedTurn(
  token: RequestToken, gatewayUrl: string, chatId: string, runId: string, queuedTurnId: string, input: CanonicalSteerQueuedChatTurnRequest,
) {
  return fetchSteering(token, chatRequest(gatewayUrl, STEER_ERROR,
    [chatSegment(chatId), "runs", runSegment(runId), "queued-turns", queuedTurnSegment(queuedTurnId), "steer"],
    CanonicalSteerQueuedChatTurnRequestSchema, input));
}
