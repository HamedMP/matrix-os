import {
  CanonicalCancelQueuedChatTurnRequestSchema, CanonicalChatIdSchema, CanonicalChatQueueAdmissionResponseSchema,
  CanonicalChatQueueCancellationResponseSchema, CanonicalChatQueuedTurnIdSchema, CanonicalChatQueueReorderResponseSchema,
  CanonicalChatQueueUpdateResponseSchema, CanonicalChatRunIdSchema, CanonicalChatRunSteeringResponseSchema,
  CanonicalQueueChatTurnRequestSchema, CanonicalReorderQueuedChatTurnsRequestSchema, CanonicalSteerChatRunRequestSchema,
  CanonicalSteerQueuedChatTurnRequestSchema, CanonicalUpdateQueuedChatTurnRequestSchema, chatMessageVersionUrl,
  type CanonicalCancelQueuedChatTurnRequest, type CanonicalChatRunSteeringResponse, type CanonicalQueueChatTurnRequest,
  type CanonicalReorderQueuedChatTurnsRequest, type CanonicalSteerChatRunRequest, type CanonicalSteerQueuedChatTurnRequest,
  type CanonicalUpdateQueuedChatTurnRequest,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

import { gatewayRequestUrl } from "./answers";
import { AuthenticatedRequestError, fetchAuthenticatedJson, fetchAuthenticatedResponse, type RequestToken } from "./http";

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

// The computer uses one code both for this and for a message the agent took but
// the chat could not save. Only the text tells them apart.
const NotDeliveredSchema = z.looseObject({
  error: z.looseObject({ safeMessage: z.literal("The Run could not be steered. Try again.") }),
});

/**
 * A change under a chat, ready to send. Rejects with `errorMessage`, before
 * anything is sent, when the server would refuse an id or the body.
 */
function chatRequest<T>(
  [token, gatewayUrl, chatId]: [RequestToken, string, string],
  method: "POST" | "PATCH" | "DELETE",
  path: readonly (string | [z.ZodType<string>, string])[],
  [schema, input]: [z.ZodType<T>, T],
  errorMessage: string,
) {
  const body = schema.safeParse(input);
  const segments = [[CanonicalChatIdSchema, chatId] as [z.ZodType<string>, string], ...path].map((segment) => (
    typeof segment === "string" ? segment : segment[0].safeParse(segment[1]).data
  ));
  const url = body.success && !segments.includes(undefined)
    ? gatewayRequestUrl(gatewayUrl, `/api/chats/${segments.map((segment) => encodeURIComponent(segment!)).join("/")}`) : null;
  if (!url) throw new AuthenticatedRequestError(errorMessage, 400);
  return { token, url, method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body.data), errorMessage };
}

const run = (id: string): [z.ZodType<string>, string] => [CanonicalChatRunIdSchema, id];
const queued = (id: string): [z.ZodType<string>, string] => [CanonicalChatQueuedTurnIdSchema, id];

/** Holds a message for the chat's next turn. The server answers a repeat under the same `clientRequestId` with the first one. */
export async function queueChatTurn(token: RequestToken, gatewayUrl: string, chatId: string, input: CanonicalQueueChatTurnRequest) {
  const request = chatRequest([token, gatewayUrl, chatId], "POST", ["queued-turns"],
    [CanonicalQueueChatTurnRequestSchema, input], "The message could not be queued. Try again.");
  return fetchAuthenticatedJson({ ...request, schema: CanonicalChatQueueAdmissionResponseSchema });
}

/** Changes what a queued message says. Refused with 409 when the chat has moved past `baseRevision`. */
export async function updateQueuedTurn(
  token: RequestToken, gatewayUrl: string, chatId: string, queuedTurnId: string, input: CanonicalUpdateQueuedChatTurnRequest,
) {
  const request = chatRequest([token, gatewayUrl, chatId], "PATCH", ["queued-turns", queued(queuedTurnId)],
    [CanonicalUpdateQueuedChatTurnRequestSchema, input], "The queued message could not be saved. Try again.");
  return fetchAuthenticatedJson({ ...request, schema: CanonicalChatQueueUpdateResponseSchema });
}

/** Puts the whole queue in this order. Refused with 409 when the chat has moved on or an id is missing. */
export async function reorderQueuedTurns(
  token: RequestToken, gatewayUrl: string, chatId: string, input: CanonicalReorderQueuedChatTurnsRequest,
) {
  const request = chatRequest([token, gatewayUrl, chatId], "PATCH", ["queued-turns", "order"],
    [CanonicalReorderQueuedChatTurnsRequestSchema, input], "The queue order could not be saved. Try again.");
  return fetchAuthenticatedJson({ ...request, schema: CanonicalChatQueueReorderResponseSchema });
}

/** Takes a message out of the queue. Refused with 409 when the chat has moved on or the message has started. */
export async function deleteQueuedTurn(
  token: RequestToken, gatewayUrl: string, chatId: string, queuedTurnId: string, input: CanonicalCancelQueuedChatTurnRequest,
) {
  const request = chatRequest([token, gatewayUrl, chatId], "DELETE", ["queued-turns", queued(queuedTurnId)],
    [CanonicalCancelQueuedChatTurnRequestSchema, input], "The queued message could not be deleted. Try again.");
  return fetchAuthenticatedJson({ ...request, schema: CanonicalChatQueueCancellationResponseSchema });
}

/** Asks for the message back at the versions the chat itself is read at. */
async function fetchSteering(request: ReturnType<typeof chatRequest>): Promise<CanonicalChatRunSteeringResponse> {
  // An error thrown while the answer is read comes out as a generic one, so the refusal is told apart out here.
  const answer = await fetchAuthenticatedResponse(
    { ...request, url: chatMessageVersionUrl(request.url, true), expectedStatuses: [503] },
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
  return fetchSteering(chatRequest([token, gatewayUrl, chatId], "POST", ["runs", run(runId), "steer"],
    [CanonicalSteerChatRunRequestSchema, input], STEER_ERROR));
}

/** Moves a queued message into the run that is working now. */
export async function steerQueuedTurn(
  token: RequestToken, gatewayUrl: string, chatId: string, runId: string, queuedTurnId: string, input: CanonicalSteerQueuedChatTurnRequest,
) {
  return fetchSteering(chatRequest([token, gatewayUrl, chatId], "POST", ["runs", run(runId), "queued-turns", queued(queuedTurnId), "steer"],
    [CanonicalSteerQueuedChatTurnRequestSchema, input], STEER_ERROR));
}
