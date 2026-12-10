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
  CanonicalForkChatRequestSchema,
  CanonicalForkChatResponseSchema,
  CanonicalUpdateChatLifecycleRequestSchema,
  CanonicalUpdateChatProjectRequestSchema,
  CanonicalUpdateChatTitleRequestSchema,
  MAX_AGENT_ATTACHMENT_BYTES,
  MasterChatListResponseSchema,
  MasterChatResponseSchema,
  canonicalChatSafeFailureReason,
  chatMessageVersionUrl,
  type CanonicalChatMessagePart,
  type CanonicalChatApprovalDecision,
  type CanonicalChatTransportFrame,
  type CanonicalCreateChatRequest,
  type CanonicalCreateChatTurnRequest,
  type ChatMasterScope,
} from "@matrix-os/contracts";
import type { MatrixClient } from "@matrix-os/client";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";
import { normalizeCatalogWire } from "./catalog";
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

export type AttachmentReference = Extract<CanonicalChatMessagePart, { type: "attachment_reference" }>;
const SAFE_MIME = /^[A-Za-z0-9][A-Za-z0-9.+/-]{0,119}$/;
const DIRECT_ATTACHMENT = /^temporary\/desktop-chat\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const SharePreviewSchema = z.object({
  messages: z.array(z.unknown()).max(200), revision: z.number().int().min(0), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).passthrough();
const ShareCreatedSchema = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: z.string().max(40) }).passthrough();
const UploadReceiptSchema =z.object({ ok: z.literal(true), path: z.string().max(1024), size: z.number().int().min(0) }).passthrough();

/** A label people see and a path-safe file name (no separators, no control characters). */
export function safeAttachmentName(name: string): { label: string; pathName: string } {
  const label = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120) || "Attachment";
  const pathName = label.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._-]+/, "").slice(0, 120);
  return { label, pathName: pathName || "Attachment" };
}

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

/**
 * A computer's gateway URL for an API path. A gateway path can carry its own query (platform
 * session routing: `/vm/<handle>?runtime=<slot>`), so the two queries are merged, not appended.
 */
export function gatewayUrl(root: string, path: string): string {
  const [rootPath = "", rootQuery = ""] = root.split("?", 2);
  const [apiPath = "", apiQuery = ""] = path.split("?", 2);
  const query = [apiQuery, rootQuery].filter(Boolean).join("&");
  return `${rootPath.replace(/\/+$/, "")}${apiPath}${query ? `?${query}` : ""}`;
}

export function createChatApi(base: () => Promise<string>) {
  async function request<T>(path: string, parse: (value: unknown) => T, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
    const [root, token] = await Promise.all([base(), currentBearer()]);
    const response = await fetch(gatewayUrl(root, negotiate(path)), {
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
      const response = await fetch(gatewayUrl(root, "/api/chat-providers?includeConnectionLabels=true&includeConnectionState=true"), {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new ChatRequestError(response.status);
      const { wire, keyless } = normalizeCatalogWire(await response.json());
      return { catalog: CanonicalProviderCatalogSchema.parse(wire), keyless };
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
    masters() {
      return request("/api/chats/master", (value) => MasterChatListResponseSchema.parse(value));
    },
    listArchived(limit = 100) {
      const query = new URLSearchParams({ limit: String(limit), lifecycle: "archived" });
      return request(`/api/chats?${query}`, (value) => CanonicalChatListResponseSchema.parse(value));
    },
    // ---- row actions (L10.1): every write carries the revision or version it was based on ----
    rename(chatId: string, title: string, expectedTitleVersion: number) {
      const body = CanonicalUpdateChatTitleRequestSchema.parse({ title, expectedTitleVersion });
      return request(`${chatPath(chatId)}/title`, (value) => CanonicalChatRecordSchema.parse(value), { method: "PATCH", body });
    },
    setPinned(chatId: string, pinned: boolean) {
      return request(`${chatPath(chatId)}/user-state`, (value) => CanonicalChatRecordSchema.parse(value), { method: "PATCH", body: { pinned } });
    },
    setLifecycle(chatId: string, lifecycle: "active" | "archived", baseRevision: number) {
      const body = CanonicalUpdateChatLifecycleRequestSchema.parse({ lifecycle, baseRevision });
      return request(`${chatPath(chatId)}/lifecycle`, (value) => CanonicalChatRecordSchema.parse(value), { method: "PATCH", body });
    },
    setProject(chatId: string, projectId: string | null, baseRevision: number) {
      const body = CanonicalUpdateChatProjectRequestSchema.parse({ projectId, baseRevision });
      return request(`${chatPath(chatId)}/project`, (value) => CanonicalChatRecordSchema.parse(value), { method: "PATCH", body });
    },
    /** Seen: clears the "Done" badge of a finished run once the user has looked at the chat. */
    acknowledge(chatId: string, runId: string) {
      return request(`${chatPath(chatId)}/runs/${encodeURIComponent(runId)}/acknowledge`, (value) => CanonicalChatRecordSchema.parse(value), { method: "POST", body: {} });
    },
    markUnread(chatId: string) {
      return request(`${chatPath(chatId)}/read-state`, (value) => CanonicalChatRecordSchema.parse(value), { method: "PATCH", body: { type: "mark_unread" } });
    },
    fork(chatId: string) {
      const body = CanonicalForkChatRequestSchema.parse({ clientRequestId: requestId() });
      return request(`${chatPath(chatId)}/fork`, (value) => CanonicalForkChatResponseSchema.parse(value), { method: "POST", body, timeoutMs: 30_000 });
    },
    /** Deletes an archived chat (the server only deletes archived chats with the revision the user saw). */
    deleteArchived(chatId: string, baseRevision: number) {
      const query = new URLSearchParams({ clientRequestId: requestId(), baseRevision: String(baseRevision) });
      return request(`${chatPath(chatId)}/archived?${query}`, () => true, { method: "DELETE" });
    },
    /** What a share would publish: message count, and the revision + fingerprint the create must match. */
    sharePreview(chatId: string) {
      return request(`${chatPath(chatId)}/shares/preview`, (value) => SharePreviewSchema.parse(value));
    },
    shareCreate(chatId: string, revision: number, fingerprint: string) {
      return request(`${chatPath(chatId)}/shares`, (value) => ShareCreatedSchema.parse(value), { method: "POST", body: { revision, confirmed: true, fingerprint } });
    },
    /** Where this computer's gateway answers, for links people open outside Studio. */
    base,
    /** Uploads one file for a turn (direct child of temporary/desktop-chat; the gateway sweeps it on a TTL). */
    async uploadAttachment(file: Blob, name: string): Promise<AttachmentReference> {
      const { label, pathName } = safeAttachmentName(name);
      const mimeType = SAFE_MIME.test(file.type) ? file.type : "application/octet-stream";
      if (file.size > MAX_AGENT_ATTACHMENT_BYTES) throw new ChatRequestError(413, "attachment_too_large");
      const id = requestId().slice(4, 36);
      const path = `temporary/desktop-chat/${id}-${pathName}`;
      const [root, token] = await Promise.all([base(), currentBearer()]);
      const response = await fetch(gatewayUrl(root, `/api/files/blob?path=${encodeURIComponent(path)}`), {
        method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": mimeType }, body: file,
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new ChatRequestError(response.status, await errorCode(response));
      const receipt = UploadReceiptSchema.parse(await response.json());
      if (receipt.path !== path || receipt.size !== file.size) throw new ChatRequestError(502);
      return {
        type: "attachment_reference", attachmentId: `studio_upload_${id}`, kind: mimeType.startsWith("image/") ? "image" : "file",
        label, mimeType, sizeBytes: file.size, ownerReference: path,
      };
    },
    /** Removes an upload the user took back before sending. */
    async deleteAttachment(path: string) {
      if (!DIRECT_ATTACHMENT.test(path)) return;
      const [root, token] = await Promise.all([base(), currentBearer()]);
      const response = await fetch(gatewayUrl(root, `/api/files/blob?path=${encodeURIComponent(path)}`), {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new ChatRequestError(response.status);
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
          const response = await fetch(gatewayUrl(root, query), {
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
    resolved ??= client.computers.get(slot).then((computer) => {
      // Only a same-origin /vm/ route: never a URL that could send the bearer elsewhere.
      if (!/^\/vm\/[A-Za-z0-9._-]{1,64}\/?(?:\?runtime=[A-Za-z0-9._:-]{1,160})?$/.test(computer.gatewayPath)) throw new ChatRequestError(502, "invalid_gateway_path");
      return computer.gatewayPath.replace(/\/+(?=\?|$)/, "");
    });
    const attempt = resolved;
    attempt.catch((error: unknown) => {
      // Forget a failed lookup so the next call asks again; the caller reports it.
      if (resolved === attempt) resolved = null;
      console.warn("[chat] computer address unavailable", error instanceof ChatRequestError ? error.code : error instanceof Error ? error.name : typeof error);
    });
    return attempt;
  };
}
