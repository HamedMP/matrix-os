import { z } from "zod/v4";
import type { GmailChatOutcome, GmailChatProcessingGate } from "../google-data/runtime/chat-gmail-gate.js";
import { GOOGLE_PROCESSING_HEADER, signGoogleProcessingEnvelope } from "../google-data/runtime/envelope.js";
import { resolveIntegrationConnection } from "./connection-selection.js";

export interface GmailChatProxyOptions {
  gate: Pick<GmailChatProcessingGate, "prepare">;
  /** Host pilot admission: Gmail processing is enabled only for the configured owner. */
  processingEnabled(ownerId: string): boolean;
}
const CallBody = z.object({
  service: z.literal("gmail"), action: z.string().min(1).max(64),
  label: z.string().max(240).optional(), connectionId: z.uuid().optional(),
}).passthrough();
const InventoryRow = z.object({
  id: z.string(), service: z.string(), account_label: z.string(), status: z.string(), connection_method: z.string().optional(),
});
type Refusal = { status: 403 | 409 | 503; body: { error: string; code: string; retryable?: boolean;
  recovery?: { action: "start_new_chat"; instanceIds: string[] } } };
export type GmailChatProxyDecision =
  | { kind: "forward" }
  | { kind: "signed"; body: string; header: string }
  | { kind: "refused"; refusal: Refusal };

const KEEP_CONNECTED = "The Gmail account stays connected; don't reconnect it.";
/** Safe copy only: the model relays this to the owner. No provider, profile or credential detail. */
export function gmailChatRefusal(outcome: Exclude<GmailChatOutcome, { status: "authorized" }> | { status: "not_enabled" }): Refusal {
  switch (outcome.status) {
    case "route_not_eligible": {
      const route = outcome.routeLabel ?? "This chat's AI route";
      const why = outcome.reason === "retention_unsupported"
        ? "can't keep Gmail data within Matrix's retention and deletion controls yet" : "isn't approved to process Gmail data";
      const offer = outcome.alternatives.length
        ? ` To use Gmail, start a new chat with ${outcome.alternatives.map(item => item.label).join(" or ")}.`
        : " No AI route on this computer is approved for Gmail data yet.";
      return { status: 403, body: { code: "gmail_route_not_eligible",
        error: `${route} ${why}, so nothing was read.${offer} ${KEEP_CONNECTED}`,
        ...(outcome.alternatives.length ? { recovery: { action: "start_new_chat" as const, instanceIds: outcome.alternatives.map(item => item.instanceId) } } : {}) } };
    }
    case "consent_pending":
      return { status: 409, body: { code: "gmail_consent_pending", retryable: true,
        error: `Waiting for the owner to allow Gmail data in this chat. The approval card is open; call this tool again after they answer. ${KEEP_CONNECTED}` } };
    case "consent_declined":
      return { status: 403, body: { code: "gmail_consent_declined",
        error: `The owner declined Gmail data for this chat, so nothing was read. ${KEEP_CONNECTED}` } };
    case "not_enabled":
      return { status: 403, body: { code: "gmail_processing_not_enabled",
        error: `Gmail processing in chat isn't enabled on this computer yet, so nothing was read. ${KEEP_CONNECTED}` } };
    default:
      return { status: 503, body: { code: "gmail_processing_unavailable", retryable: true,
        error: `Gmail processing is temporarily unavailable. Try again shortly. ${KEEP_CONNECTED}` } };
  }
}

/** Chat tool calls to native (Matrix-connected) Gmail go through the shared gate.
 * Pipedream Gmail and every other service keep their existing path unchanged.
 * The selected account follows the platform's own selection rules, and the
 * envelope signs the exact forwarded bytes with that canonical account. */
export async function prepareGmailChatProxyRequest(input: {
  ownerId: string; runId: string; path: "/call" | "/read-call"; rawBody: string; machineToken: string; signal: AbortSignal;
  listInventory(signal: AbortSignal): Promise<unknown>;
  options: GmailChatProxyOptions;
}): Promise<GmailChatProxyDecision> {
  let parsed: z.infer<typeof CallBody>;
  try {
    const body = CallBody.safeParse(JSON.parse(input.rawBody));
    if (!body.success) return { kind: "forward" };
    parsed = body.data;
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return { kind: "forward" };
    throw error;
  }
  const rows = z.array(InventoryRow).max(500).safeParse(await input.listInventory(input.signal));
  if (!rows.success) return { kind: "refused", refusal: gmailChatRefusal({ status: "unavailable" }) };
  // Reconnect-only rows reserve saved labels. Default and pinned calls use active accounts.
  const candidates = parsed.label && !parsed.connectionId ? rows.data : rows.data.filter(row => row.status === "active");
  const selected = resolveIntegrationConnection(candidates, "gmail", parsed.label);
  // Missing/ambiguous accounts and Pipedream accounts keep the platform's own handling.
  if (selected.kind !== "found" || selected.connection.status !== "active" || selected.connection.connection_method !== "matrix"
    || (parsed.connectionId && parsed.connectionId !== selected.connection.id)) return { kind: "forward" };
  if (!input.options.processingEnabled(input.ownerId)) return { kind: "refused", refusal: gmailChatRefusal({ status: "not_enabled" }) };
  const outcome = await input.options.gate.prepare({ ownerId: input.ownerId, runId: input.runId,
    googleAccountId: selected.connection.id, accountLabel: selected.connection.account_label, actionId: parsed.action, signal: input.signal });
  if (outcome.status !== "authorized") return { kind: "refused", refusal: gmailChatRefusal(outcome) };
  const body = JSON.stringify({ ...parsed, connectionId: outcome.claim.googleAccountId });
  const header = signGoogleProcessingEnvelope(outcome.claim, { method: "POST", path: input.path, body, machineToken: input.machineToken });
  return { kind: "signed", body, header };
}
export { GOOGLE_PROCESSING_HEADER };
