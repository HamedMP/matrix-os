/**
 * Server-side integration access for bots (spec 536). Bots never hold a
 * bearer: the gateway calls integrations for the owner. On a customer
 * machine that is the platform's internal integrations route, authenticated
 * with the machine token and a signed delegation of the owner; with local
 * integrations it is the gateway's own routes, called in process. Accounts
 * use a unique service label and the immutable connection ID from the grant.
 * Every call is bounded in time and size, and failures surface as allowlisted
 * codes, never upstream text.
 */
import { Hono } from "hono";
import { GOOGLE_PROCESSING_HEADER, signGoogleProcessingEnvelope, type GoogleProcessingClaim } from "../google-data/runtime/envelope.js";
import { z } from "zod/v4";
import { delegatedIntegrationHeaders } from "../integrations/delegated-identity.js";
import { REFRESH_LIMITS } from "../integrations/refresh/contracts.js";
import { INTEGRATION_READ_SCOPE_HEADER } from "../integrations/scope-provenance.js";
import { appIntegrationReplyBytes } from "@matrix-os/contracts";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../request-principal.js";
import { BotBrokerActionError } from "./broker-actions.js";
import { createPlatformIntegrationPacer } from "./platform-integration-pacing.js";

const LIST_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 25_000;
const MAX_LIST_BYTES = 128 * 1024;
const MAX_CALL_BYTES = 256 * 1024;
const MAX_GMAIL_ATTACHMENT_CALL_BYTES = 1536 * 1024;
// Manual imports validate the data page separately; allow bounded JSON framing
// and the optional summary without increasing ordinary bot response limits.
const MAX_IMPORT_CALL_BYTES = REFRESH_LIMITS.maxPageBytes + 32 * 1024;
const MAX_CATALOG_BYTES = 1024 * 1024;
const MAX_CONNECTIONS = 256;

export type BotIntegrationErrorCode = "unavailable" | "ambiguous" | "missing" | "invalid" | "denied" | "resync_required" | "conflict";

/** effectUnknown is set only after a non-read service call enters transport. */
export class BotIntegrationError extends Error {
  constructor(readonly code: BotIntegrationErrorCode, readonly effectUnknown = false) {
    super(`Integration request failed: ${code}`);
    this.name = "BotIntegrationError";
  }
}

export interface BotIntegrationConnection {
  connectionId: string;
  service: string;
  label: string;
  email?: string | null;
}

/** Sends one request for the owner and returns the upstream response. */
export type BotIntegrationTransport = (ownerId: string, request: {
  method: "GET" | "POST";
  path: string;
  body?: Record<string, unknown>;
  readScope?: boolean;
  /** Trusted server value; never serialized into the body or accepted from tool JSON. */
  processingClaim?: GoogleProcessingClaim;
  ownerConsentProof?: string;
  /**
   * Trusted authorization at the actual transport boundary, after any queue wait: the caller's
   * last word. Every transport asks it at the moment the request leaves (the platform transport
   * queues first). When it rejects, nothing is sent and its error reaches the caller unchanged:
   * a broker guard's BotBrokerActionError, or an app gate's BotIntegrationNotSentError.
   */
  beforeSend?: (signal: AbortSignal) => Promise<void>;
  signal: AbortSignal;
}) => Promise<Response>;

/** A `beforeSend` gate refused the request: it never left the gateway, so it had no effect. */
export class BotIntegrationNotSentError extends Error {
  constructor(readonly reason: unknown) {
    super("Integration request not sent");
    this.name = "BotIntegrationNotSentError";
  }
}

/** Asks a request's gate; its refusal becomes the one error that means "not sent". */
async function askBeforeSend(gate: (() => Promise<void>) | undefined): Promise<void> {
  try { await gate?.(); }
  catch (error: unknown) { throw new BotIntegrationNotSentError(error); }
}

const InventorySchema = z.array(z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/),
  service: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  account_label: z.string().min(1).max(120),
  account_email: z.string().max(254).nullable().optional(),
  status: z.string().max(32),
}).passthrough()).max(MAX_CONNECTIONS);

const CallResultSchema = z.object({ data: z.unknown(), summary: z.string().max(2_000).optional() }).passthrough();
const ConnectResultSchema = z.object({ url: z.url({ protocol: /^https$/ }).max(4_096) }).passthrough();
const ActionParamSchema = z.object({
  type: z.enum(["string", "number", "boolean", "object", "array"]),
  required: z.boolean().optional(), description: z.string().max(4_096).optional(),
  minLength: z.number().int().min(0).max(1_000_000).optional(),
  maxLength: z.number().int().min(0).max(1_000_000).optional(),
  minimum: z.number().finite().optional(), maximum: z.number().finite().optional(),
  pattern: z.string().max(1024).optional(), patternMessage: z.string().max(4096).optional(),
});
const CatalogActionSchema = z.object({ description: z.string().max(8_192), risk: z.enum(["read", "write", "destructive"]),
  params: z.record(z.string().min(1).max(128), ActionParamSchema).refine(params => Object.keys(params).length <= 128) });
const CatalogSchema = z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  actions: z.record(z.string().min(1).max(128), CatalogActionSchema).refine(actions => Object.keys(actions).length <= 128) })).max(256);
export type BotIntegrationAction = z.infer<typeof CatalogActionSchema> & { id: string };

async function boundedText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    throw new BotIntegrationError("unavailable");
  }
  if (signal.aborted) { await response.body?.cancel(); throw new BotIntegrationError("unavailable"); }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch((error: unknown) => console.warn("[bots] integration body cancellation failed:", error instanceof Error ? error.name : "UnknownError")); };
  signal.addEventListener("abort", abort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try { for (;;) {
    const { done, value } = await reader.read();
    if (signal.aborted) throw new BotIntegrationError("unavailable");
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new BotIntegrationError("unavailable");
    }
    chunks.push(value);
  } } finally { signal.removeEventListener("abort", abort); reader.releaseLock(); }
  return Buffer.concat(chunks, size).toString("utf8");
}

function failureFor(status: number): BotIntegrationErrorCode {
  if (status === 409) return "ambiguous";
  if (status === 400 || status === 404) return "missing";
  if (status === 403 || status === 401) return "denied";
  // The provider refused a conditional write: nothing changed.
  if (status === 412) return "conflict";
  return "unavailable";
}

async function readJson(response: Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  if (!response.ok) {
    if (response.status === 409) {
      try {
        const body: unknown = JSON.parse(await boundedText(response, 4096, signal));
        if (z.object({ code: z.literal("gmail_history_expired"), resync_required: z.literal(true) }).safeParse(body).success) {
          throw new BotIntegrationError("resync_required");
        }
      } catch (error: unknown) {
        if (error instanceof BotIntegrationError) throw error;
        if (!(error instanceof SyntaxError)) throw new BotIntegrationError("unavailable");
      }
      throw new BotIntegrationError("ambiguous");
    }
    await response.body?.cancel();
    throw new BotIntegrationError(failureFor(response.status));
  }
  try {
    return JSON.parse(await boundedText(response, maxBytes, signal));
  } catch (error: unknown) {
    if (error instanceof BotIntegrationError) throw error;
    throw new BotIntegrationError("unavailable");
  }
}

export function createBotIntegrationClient(transport: BotIntegrationTransport) {
  async function send<T>(ownerId: string, request: Omit<Parameters<BotIntegrationTransport>[1], "signal">, timeoutMs: number, parse: (response: Response, signal: AbortSignal) => Promise<T>, signal?: AbortSignal, mayHaveEffect = false, appGate?: () => Promise<void>): Promise<T> {
    const bounded = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    // Cancellation before entering the transport proves no service action was sent.
    if (bounded.aborted) throw new BotIntegrationError("unavailable");
    let response: Response;
    try {
      // The app gate is asked here for every transport, and again (with the broker guard, which is
      // asked only there) by the transport when the request leaves.
      await askBeforeSend(appGate);
      const guard = request.beforeSend;
      const beforeSend = appGate
        ? async (leaving: AbortSignal) => { await askBeforeSend(appGate); await guard?.(leaving); }
        : guard;
      response = await transport(ownerId, { ...request, ...(beforeSend ? { beforeSend } : {}), signal: bounded });
    } catch (error: unknown) {
      // The late guard refused before the transport sent anything. Keep the broker's definite refusal.
      if (error instanceof BotBrokerActionError) throw error;
      // Refused by the caller's own gate: nothing was sent, so there is no effect to be unsure of.
      if (error instanceof BotIntegrationNotSentError) throw error;
      console.warn("[bots] integration request failed:", error instanceof Error ? error.name : "UnknownError");
      // Once transport is entered, a lost response cannot prove a write/send failed.
      throw new BotIntegrationError("unavailable", mayHaveEffect);
    }
    try {
      return await parse(response, bounded);
    } catch (error: unknown) {
      // The route's allowlisted 400/401/403/404/409 refusals precede the service
      // action; a 412 is the provider refusing a conditional write, so nothing changed.
      // action. Server failures or an unreadable success result are uncertain.
      if (error instanceof BotIntegrationError && error.code !== "unavailable") throw error;
      throw new BotIntegrationError("unavailable", mayHaveEffect);
    }
  }

  type CallInput = { service: string; action: string; label: string; connectionId?: string; params: Record<string, unknown>; read: boolean; processingClaim?: GoogleProcessingClaim;
    beforeSend?: (signal: AbortSignal) => Promise<void> };
  async function call(ownerId: string, input: CallInput, maxBytes: number, signal?: AbortSignal, appGate?: () => Promise<void>) {
    return send(ownerId, {
      method: "POST",
      path: input.read ? "/read-call" : "/call",
      body: { service: input.service, action: input.action, label: input.label, params: input.params, ...(input.connectionId ? { connectionId: input.connectionId } : {}) },
      readScope: input.read,
      ...(input.processingClaim ? { processingClaim: input.processingClaim } : {}),
      ...(input.beforeSend ? { beforeSend: input.beforeSend } : {}),
    }, CALL_TIMEOUT_MS, async (response, bounded) => {
      const result = CallResultSchema.safeParse(await readJson(response, maxBytes, bounded));
      if (!result.success) throw new BotIntegrationError("unavailable");
      return { data: result.data.data, ...(result.data.summary !== undefined ? { summary: result.data.summary } : {}) };
    }, signal, !input.read, appGate);
  }

  return {
    /** The owner's active connected accounts. */
    async inventory(ownerId: string, signal?: AbortSignal): Promise<BotIntegrationConnection[]> {
      return send(ownerId, { method: "GET", path: "/" }, LIST_TIMEOUT_MS, async (response, bounded) => {
        const rows = InventorySchema.safeParse(await readJson(response, MAX_LIST_BYTES, bounded));
        if (!rows.success) throw new BotIntegrationError("unavailable");
        return rows.data.filter((row) => row.status === "active")
          .map((row) => ({ connectionId: row.id, service: row.service, label: row.account_label, email: row.account_email ?? null }));
      }, signal);
    },
    /** Owner-authenticated catalog, narrowed by the current server projection. */
    async describe(ownerId: string, input: { service: string; readOnly: boolean }, signal?: AbortSignal): Promise<BotIntegrationAction[]> {
      return send(ownerId, { method: "GET", path: "/agent-catalog", ...(input.readOnly ? { readScope: true } : {}) }, LIST_TIMEOUT_MS, async (response, bounded) => {
        const parsed = CatalogSchema.safeParse(await readJson(response, MAX_CATALOG_BYTES, bounded));
        if (!parsed.success) throw new BotIntegrationError("unavailable");
        const services = parsed.data.filter(service => service.id === input.service);
        if (services.length !== 1) return [];
        return Object.entries(services[0]!.actions).filter(([, action]) => !input.readOnly || action.risk === "read")
          .map(([id, action]) => ({ id, ...action }));
      }, signal);
    },
    /** A provider-hosted consent URL for connecting a new account of `service`. */
    async connect(ownerId: string, service: string, signal?: AbortSignal): Promise<string> {
      return send(ownerId, { method: "POST", path: "/connect", body: { service } }, LIST_TIMEOUT_MS, async (response, bounded) => {
        const result = ConnectResultSchema.safeParse(await readJson(response, MAX_LIST_BYTES, bounded));
        if (!result.success) throw new BotIntegrationError("unavailable");
        return result.data.url;
      }, signal);
    },
    /** Asks integrations to pick up accounts connected since the last sync. */
    async sync(ownerId: string, signal?: AbortSignal): Promise<void> {
      await send(ownerId, { method: "POST", path: "/sync" }, CALL_TIMEOUT_MS, async (response, bounded) => {
        await readJson(response, MAX_CALL_BYTES, bounded);
      }, signal);
    },
    /** Trusted manual-import seam: fixed bounded allowance and read-only routing. */
    async callImportRead(ownerId: string, input: Omit<CallInput, "read">, signal?: AbortSignal) {
      return call(ownerId, { ...input, read: true }, MAX_IMPORT_CALL_BYTES, signal);
    },
    /** Runs one action on the account with `label`. Reads use the read-only route, which never syncs. */
    async call(ownerId: string, input: CallInput, signal?: AbortSignal) {
      const maxBytes = input.read && input.service === "gmail" && input.action === "get_attachment"
        ? MAX_GMAIL_ATTACHMENT_CALL_BYTES : MAX_CALL_BYTES;
      return call(ownerId, input, maxBytes, signal);
    },
    /**
     * Trusted app seam: action-specific read budgets do not expand ordinary bot calls.
     * `beforeSend` is asked at the moment the action leaves (see BotIntegrationTransport); when it
     * rejects, the action is not sent and this rejects with BotIntegrationNotSentError.
     */
    async callAppAction(ownerId: string, input: CallInput, signal?: AbortSignal, beforeSend?: () => Promise<void>) {
      const maxBytes = input.read ? appIntegrationReplyBytes(input.service, input.action) : MAX_CALL_BYTES;
      return call(ownerId, input, maxBytes, signal, beforeSend);
    },
  };
}

export type BotIntegrationClient = ReturnType<typeof createBotIntegrationClient>;

/** The platform's internal integrations route, as the owner, with the machine token. */
export function createPlatformIntegrationTransport(options: { baseUrl: string; machineToken: string; fetchImpl?: typeof fetch }): BotIntegrationTransport {
  const base = options.baseUrl.replace(/\/$/, "");
  const paced = createPlatformIntegrationPacer();
  return async (ownerId, input) => {
    // Snapshot the reviewed target before waiting; sign fresh authority only
    // when dispatched, without observing caller mutations during the wait.
    const request = { ...input,
      ...(input.body ? { body: structuredClone(input.body) } : {}),
      ...(input.processingClaim ? { processingClaim: structuredClone(input.processingClaim) } : {}),
    };
    // The pacer asks `beforeSend` once the request has waited its turn, right before it starts it.
    return paced(request.signal, async () => {
      const headers = new Headers({
        authorization: `Bearer ${options.machineToken}`,
        ...delegatedIntegrationHeaders(ownerId, options.machineToken),
      });
      const body = request.body ? JSON.stringify(request.body) : undefined;
      if (request.signal.aborted) throw new BotIntegrationError("unavailable");
      if (request.processingClaim) {
        if (request.method !== "POST" || !["/call", "/read-call"].includes(request.path)
          || request.processingClaim.ownerId !== ownerId || request.body?.service !== "gmail"
          || request.body.connectionId !== request.processingClaim.googleAccountId) throw new BotIntegrationError("unavailable");
        headers.set(GOOGLE_PROCESSING_HEADER, signGoogleProcessingEnvelope(request.processingClaim, {
          method: request.method, path: request.path, body: body!, machineToken: options.machineToken,
        }));
      }
      if (request.ownerConsentProof) {
        if (request.method !== "POST" || request.path !== "/gmail/processing-consents") throw new BotIntegrationError("unavailable");
        headers.set("x-matrix-custom-mcp-approval-proof", request.ownerConsentProof);
      }
      if (body) headers.set("content-type", "application/json");
      if (request.readScope) headers.set(INTEGRATION_READ_SCOPE_HEADER, "read");
      return (options.fetchImpl ?? fetch)(`${base}${request.path === "/" ? "" : request.path}`, {
        method: request.method,
        headers,
        ...(body ? { body } : {}),
        redirect: "error",
        signal: request.signal,
      });
    }, request.beforeSend);
  };
}

/** The gateway's own integration routes, called in process for the owner. */
export function createLocalIntegrationTransport(routes: Hono): BotIntegrationTransport {
  return async (ownerId, request) => {
    // Local owner projection does not establish a machine-bound collection authority.
    if (request.processingClaim) throw new BotIntegrationError("unavailable");
    // This adapter is called by trusted server code, never by an app page.
    // Project its owner into verified context instead of trusting an HTTP header.
    const local = new Hono();
    local.use("*", async (c, next) => {
      setPlatformVerifiedPrincipal(c, ownerId);
      markAuthContextReady(c);
      await next();
    });
    local.route("/", routes);
    const headers = new Headers();
    if (request.body) headers.set("content-type", "application/json");
    if (request.readScope) headers.set(INTEGRATION_READ_SCOPE_HEADER, "read");
    await request.beforeSend?.(request.signal);
    if (request.signal.aborted) throw new BotIntegrationError("unavailable");
    return local.request(request.path, {
      method: request.method,
      headers,
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
      signal: request.signal,
    });
  };
}
