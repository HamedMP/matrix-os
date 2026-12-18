/**
 * The compose conversation (spec 2797 → Composer): what the owner asked on a
 * view and what Matrix did, said or why it failed, from `GET
 * /compose/history`. Read only; a failed read throws so the panel can say so.
 */
import { z } from "zod/v4";
import { gatewayHref } from "../host/gateway-href";

const TIMEOUT_MS = 10_000;
export const CONVERSATION_LIMIT = 50;

const TurnSchema = z.object({
  id: z.string().max(80),
  viewId: z.string().max(80).nullable(),
  prompt: z.string().max(8_000),
  outcome: z.string().max(4_000).nullable(),
  status: z.enum(["running", "waiting", "done", "failed", "stopped"]),
  at: z.string().max(40),
});
const BodySchema = z.object({ turns: z.array(z.unknown()).max(CONVERSATION_LIMIT) });

/** A turn with its time already worded for the owner (formatted when read, not while drawing). */
export type ConversationTurn = z.infer<typeof TurnSchema> & { when: string };

function wordedTime(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The view's turns, oldest first, so the panel reads top to bottom like a chat. */
export async function listConversation(gatewayUrl: string, viewId: string): Promise<ConversationTurn[]> {
  const path = `/api/blackboard/compose/history?viewId=${encodeURIComponent(viewId)}&limit=${CONVERSATION_LIMIT}`;
  const response = await fetch(gatewayHref(gatewayUrl, path), { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Conversation request failed (${response.status})`);
  const body = BodySchema.parse(await response.json());
  return body.turns.flatMap((turn) => {
    const parsed = TurnSchema.safeParse(turn);
    return parsed.success ? [{ ...parsed.data, when: wordedTime(parsed.data.at) }] : [];
  }).reverse();
}
