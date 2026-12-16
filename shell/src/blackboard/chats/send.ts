/**
 * Sends the owner's words into the open Chat (spec 2797 → `kind: chat`
 * views: the composer is the thread's input). It runs the thread node's
 * stored `send` action (`chats.send`) through the action route, so the
 * gateway checks the view's scopes: the first send asks the owner through
 * the host's trust prompt, and the gateway sends the message once approved.
 */
import { logFailure } from "../compose/messages";
import { gatewayHref } from "../host/gateway-href";

const TIMEOUT_MS = 15_000;

export type ChatSendOutcome = "sent" | "approval" | "failed";

async function answer(response: Response): Promise<{ ok?: unknown; code?: unknown } | null> {
  try {
    return (await response.json()) as { ok?: unknown; code?: unknown } | null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function sendToChat(input: { gatewayUrl: string; viewId: string; nodeId: string; chatId: string; text: string }): Promise<ChatSendOutcome> {
  try {
    const response = await fetch(gatewayHref(input.gatewayUrl, `/api/blackboard/views/${encodeURIComponent(input.viewId)}/actions`), {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nodeId: input.nodeId, event: "send", state: { chat: input.chatId }, params: { text: input.text } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await answer(response);
    if (response.status === 202 && body?.code === "approval_required") return "approval";
    if (response.ok && body?.ok === true) return "sent";
    console.warn("[blackboard] chat send refused:", response.status);
    return "failed";
  } catch (error) {
    logFailure("chat send", error);
    return "failed";
  }
}
