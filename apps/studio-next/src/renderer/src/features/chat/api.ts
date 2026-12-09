import {
  CanonicalChatApprovalSubmissionResponseSchema,
  CanonicalChatDetailResponseSchema,
  CanonicalChatIdSchema,
  CanonicalChatListResponseSchema,
  CanonicalChatQueueAdmissionResponseSchema,
  CanonicalChatRecordSchema,
  CanonicalChatRunAdmissionResponseSchema,
  CanonicalChatRunCancellationResponseSchema,
  CanonicalChatTransportFrameSchema,
  CanonicalChatTurnAdmissionResponseSchema,
  CanonicalCreateChatRequestSchema,
  CanonicalCreateChatTurnRequestSchema,
  CanonicalProviderCatalogSchema,
  MasterChatResponseSchema,
  canonicalChatSafeFailureReason,
  chatMessageVersionUrl,
  type CanonicalChatApprovalDecision,
  type CanonicalChatTransportFrame,
  type CanonicalCreateChatRequest,
  type CanonicalCreateChatTurnRequest,
  type ChatMasterScope,
} from "@matrix-os/contracts";
import type { MatrixClient } from "@matrix-os/client";
import { currentBearer } from "@/platform/client";
import { createSseParser } from "./merge";

/**
 * The chat API of one computer. @matrix-os/client has no chat operations yet (spec 2773
 * public API lists none), so this calls the gateway's canonical chat routes directly with
 * the client's bearer, through this origin (dev proxy / studio://) or the computer's gatewayPath.
 */
const TIMEOUT_MS = 10_000;
const MAX_ERROR_BYTES = 4096;

export class ChatRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super("Chat request failed");
    this.name = "ChatRequestError";
  }
}

/** Reviewed copy for a failed request; never server text. */
export function chatErrorMessage(error: unknown): string {
  if (error instanceof ChatRequestError) return canonicalChatSafeFailureReason(error.code) ?? "Couldn't reach this computer. Try again.";
  return "Couldn't reach this computer. Try again.";
}

const requestId = () => `req_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
export const newRequestId = requestId;

/** Response versions this renderer reads (the newest message, funding and read-state wires). */
function negotiate(path: string): string {
  const join = path.includes("?") ? "&" : "?";
  return `${path}${join}fundingVersion=1&readStateVersion=1&importSourceVersion=1`;
}

async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const text = await response.text();
    if (text.length > MAX_ERROR_BYTES) return undefined;
    const body = JSON.parse(text) as { error?: { code?: unknown } | unknown };
    const error = body.error;
    return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
  } catch (error: unknown) {
    console.warn("[chat] error body unreadable", error instanceof Error ? error.name : "UnknownError");
    return undefined;
  }
}

export function createChatApi(base: () => Promise<string>) {
  async function request<T>(path: string, parse: (value: unknown) => T, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
    const [root, token] = await Promise.all([base(), currentBearer()]);
    const response = await fetch(`${root}${negotiate(path)}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Matrix-Chat-Metadata": "1",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS),
    });
    if (!response.ok) throw new ChatRequestError(response.status, await errorCode(response));
    return parse(await response.json());
  }
  const chatPath = (chatId: string) => `/api/chats/${encodeURIComponent(CanonicalChatIdSchema.parse(chatId))}`;

  return {
    async catalog() {
      const [root, token] = await Promise.all([base(), currentBearer()]);
      const response = await fetch(`${root}/api/chat-providers?includeConnectionLabels=true&includeConnectionState=true`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new ChatRequestError(response.status);
      return CanonicalProviderCatalogSchema.parse(await response.json());
    },
    list(input: { lifecycle?: "active" | "archived"; limit?: number } = {}) {
      const query = new URLSearchParams({ limit: String(input.limit ?? 100), lifecycle: input.lifecycle ?? "active" });
      return request(`/api/chats?${query}`, (value) => CanonicalChatListResponseSchema.parse(value));
    },
    search(text: string) {
      const query = new URLSearchParams({ query: text.trim().slice(0, 200), limit: "50", lifecycle: "active" });
      return request(`/api/chats/search?${query}`, (value) => CanonicalChatListResponseSchema.parse(value));
    },
    detail(chatId: string) {
      return request(chatMessageVersionUrl(`${chatPath(chatId)}?limit=200`), (value) => CanonicalChatDetailResponseSchema.parse(value));
    },
    create(input: Omit<CanonicalCreateChatRequest, "clientRequestId">) {
      const body = CanonicalCreateChatRequestSchema.parse({ clientRequestId: requestId(), ...input });
      return request("/api/chats", (value) => CanonicalChatRecordSchema.parse(value), { method: "POST", body });
    },
    sendTurn(chatId: string, input: Omit<CanonicalCreateChatTurnRequest, "clientRequestId">) {
      const body = CanonicalCreateChatTurnRequestSchema.parse({ clientRequestId: requestId(), ...input });
      return request(chatMessageVersionUrl(`${chatPath(chatId)}/turns`), (value) => CanonicalChatTurnAdmissionResponseSchema.parse(value), { method: "POST", body, timeoutMs: 30_000 });
    },
    queueTurn(chatId: string, input: Omit<CanonicalCreateChatTurnRequest, "clientRequestId">) {
      const body = CanonicalCreateChatTurnRequestSchema.parse({ clientRequestId: requestId(), ...input });
      return request(`${chatPath(chatId)}/queued-turns`, (value) => CanonicalChatQueueAdmissionResponseSchema.parse(value), { method: "POST", body });
    },
    cancelRun(chatId: string, runId: string) {
      return request(`${chatPath(chatId)}/runs/${encodeURIComponent(runId)}/cancel`, (value) => CanonicalChatRunCancellationResponseSchema.parse(value), {
        method: "POST", body: { clientRequestId: requestId() },
      });
    },
    retryTurn(chatId: string, turnId: string, baseRevision: number) {
      return request(`${chatPath(chatId)}/turns/${encodeURIComponent(turnId)}/runs`, (value) => CanonicalChatRunAdmissionResponseSchema.parse(value), {
        method: "POST", body: { clientRequestId: requestId(), baseRevision }, timeoutMs: 30_000,
      });
    },
    approve(chatId: string, runId: string, approvalId: string, decision: CanonicalChatApprovalDecision, actionDigest?: string) {
      return request(`${chatPath(chatId)}/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
        (value) => CanonicalChatApprovalSubmissionResponseSchema.parse(value), {
          method: "POST", body: { clientRequestId: requestId(), decision, ...(actionDigest ? { actionDigest } : {}) },
        });
    },
    ensureMaster(scope: ChatMasterScope) {
      return request("/api/chats/master", (value) => MasterChatResponseSchema.parse(value), { method: "POST", body: { scope } });
    },
    /**
     * The owner's chat event stream (protocol 2: content frames carry deltas). Reconnects with
     * backoff from the last cursor; `onGap` asks the caller to reload what it shows.
     */
    events(handlers: { onFrame(frame: CanonicalChatTransportFrame): void; onGap(): void }): () => void {
      let closed = false;
      let cursor: number | undefined;
      let controller: AbortController | null = null;
      let backoff = 1000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const connect = async () => {
        if (closed) return;
        controller = new AbortController();
        try {
          const [root, token] = await Promise.all([base(), currentBearer()]);
          const query = chatMessageVersionUrl("/api/chats/events?eventVersion=2&fundingVersion=1&readStateVersion=1&importSourceVersion=1", true);
          const response = await fetch(`${root}${query}`, {
            headers: {
              Authorization: `Bearer ${token}`, Accept: "text/event-stream", "X-Matrix-Chat-Protocol": "2", "X-Matrix-Chat-Metadata": "1",
              ...(cursor === undefined ? {} : { "Last-Event-ID": String(cursor) }),
            },
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)]),
          });
          if (!response.ok || !response.body) throw new ChatRequestError(response.status);
          backoff = 1000;
          const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
          const parse = createSseParser((value) => {
            const frame = CanonicalChatTransportFrameSchema.safeParse(value);
            if (!frame.success) return;
            if (frame.data.type === "chat.event" || frame.data.type === "chat.content") cursor = frame.data.event.cursor;
            if (frame.data.type === "chat.replay.gap") { cursor = undefined; handlers.onGap(); }
            handlers.onFrame(frame.data);
          });
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            parse(chunk.value);
          }
        } catch (error: unknown) {
          if (!closed) console.warn("[chat] event stream dropped", error instanceof Error ? error.name : "UnknownError");
        }
        if (closed) return;
        timer = setTimeout(() => void connect(), backoff);
        backoff = Math.min(backoff * 2, 30_000);
      };
      void connect();
      return () => {
        closed = true;
        if (timer) clearTimeout(timer);
        controller?.abort();
      };
    },
  };
}

export type ChatApi = ReturnType<typeof createChatApi>;

/** Where a computer's gateway answers: this origin for the primary computer, its gatewayPath otherwise. */
export function computerBase(client: MatrixClient, slot: string | null): () => Promise<string> {
  if (!slot || slot === "primary") return async () => "";
  let resolved: Promise<string> | null = null;
  return () => {
    resolved ??= client.computers.get(slot).then((computer) => computer.gatewayPath.replace(/\/+$/, ""));
    resolved.catch(() => { resolved = null; });
    return resolved;
  };
}
