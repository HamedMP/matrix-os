import { APP_GENERATE_CHANNEL, AppGenerateContextSchema, APP_AI_CHANNEL, CollaborationSafeErrorCodeSchema, MAX_APP_DATABASE_REPLY_BYTES, MAX_APP_DATABASE_REQUEST_BYTES, MAX_APP_RESPONSE_CHUNKS, AppAiInputSchema, AppCapabilityInputSchema, type AppCapabilityInput, type AppAiInput } from "@matrix-os/contracts";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { registerNativeAppCapabilityIpc } from "./native-app-capabilities";
import { registerNativeAppFilesIpc, type NativeAppFilesRequester } from "./native-app-files";
import { registerNativeAppDataIpc, type NativeAppDataRequester } from "./native-app-data";
import type { NativeAppDataChangeStream } from "./native-app-data-changes";
import { APP_DATA_CHANGE_CHANNEL, AppDataChangeSchema, isAppDataChangeForIdentity } from "@matrix-os/contracts/app-data";
import { appTaskText } from "../../shared/app-task-text";
import { registerNativeAppOsIpc, type NativeAppOs, type NativeAppOsDocument, type NativeAppOsLoad } from "./native-app-os";
export { createNativeAppAiRequester } from "./native-app-ai";
import { z } from "zod/v4";
import { nativeBrowserProduct } from "../../shared/browser-products";
import { renewBrowserProductSession } from "./browser-product-bootstrap";
import { NATIVE_APP_OPEN_CHANNEL, NativeAppOpenRequestSchema, NativeAppOpenTargetSchema, type NativeAppOpenRequest, type NativeAppOpenTarget } from "../../shared/native-app-open";
import { NATIVE_APP_OPEN_CHAT_CHANNEL, NativeAppOpenChatRequestSchema, type NativeAppOpenChatRequest } from "../../shared/native-app-chat";
import {
  NATIVE_APP_QUERY_CHANNEL,
  NativeAppQuerySchema,
  type NativeAppQuery,
} from "../../shared/native-app-bridge";
import {
  NATIVE_APP_COLLABORATION_CHANNEL, NATIVE_COLLABORATION_ERROR_KEY, NativeAppCollaborationError, NativeAppCollaborationRequestSchema,
  NativeAppCollaborationStateSchema, type NativeAppCollaborationRequest,
} from "../../shared/native-app-collaboration";
import { CollaborationAppActionResponseSchema, CollaborativeAppQueryResponseSchema } from "@matrix-os/contracts";

import {
  NATIVE_APP_GATEWAY_CHANNEL,
  NativeAppGatewayRequestSchema,
  isAllowedNativeAppGatewayRequest,
  nativeAppGatewayTimeout,
  type NativeAppGatewayRequest,
} from "../../shared/native-app-gateway";

const SAFE_APP_IDENTITY = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/;
const MAX_APP_IDENTITY_LENGTH = 256;
const DEFAULT_MAX_SENDERS = 64;
const REQUEST_TIMEOUT_MS = 10_000;

const JsonRecordSchema = z.record(z.string(), z.json());
const MutationResponseSchema = z.strictObject({ ok: z.literal(true) });

function parseQueryResponse(query: NativeAppQuery, value: unknown): unknown {
  const schema = (() => {
    switch (query.action) {
      case "find":
        return z.array(JsonRecordSchema).max(10_000);
      case "findOne":
        return JsonRecordSchema.nullable();
      case "insert":
        return z.strictObject({ id: z.string().min(1).max(512) });
      case "bulkInsert":
        return z.strictObject({ ids: z.array(z.string().min(1).max(512)).max(200) });
      case "compareAndSwap":
        return z.strictObject({ ok: z.boolean() });
      case "update":
      case "bulkUpdate":
      case "delete":
        return MutationResponseSchema;
      case "count":
        return z.strictObject({ count: z.number().int().min(0) });
      case "schema":
        return JsonRecordSchema.nullable();
      case "appInfo":
        return z.strictObject({ installedVersion: z.string().min(1).max(128).nullable() });
    }
  })();
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("invalid database response");
  return parsed.data;
}

function isSafeAppIdentity(value: string): boolean {
  return value.length <= MAX_APP_IDENTITY_LENGTH && SAFE_APP_IDENTITY.test(value);
}

interface NativeAppBridgeOptions {
  authGeneration: () => number;
  /**
   * Starts a task. Called only after `appOs` got it accepted. `isCurrent` reports
   * whether the same registered app document, under the same session, still asks.
   */
  generate: (app: string, context: string, isCurrent: () => boolean) => void | Promise<void>;
  /** Without it, apps have no `MatrixOS.os` and start no tasks. */
  appOs?: NativeAppOs;
  aiRequest: (slug: string, input: AppAiInput, signal?: AbortSignal) => Promise<unknown>;
  capabilityRequest?: (app: string, input: AppCapabilityInput, signal?: AbortSignal) => Promise<unknown>;
  aiRoutesRequest?: (app: string, signal?: AbortSignal) => Promise<unknown>;
  filesRequest?: NativeAppFilesRequester;
  dataRequest?: NativeAppDataRequester;
  /** The gateway `data:change` subscription, held open while any app view is registered. */
  dataChanges?: NativeAppDataChangeStream;
  request: (slug: string, query: NativeAppQuery) => Promise<unknown>;
  collaborationRequest?: (slug: string, request: NativeAppCollaborationRequest) => Promise<unknown>;
  gatewayRequest: (slug: string, request: NativeAppGatewayRequest, routeSlug?: string) => Promise<unknown>;
  gatewayOrigin: () => string;
  resolveApp?: (request: NativeAppOpenRequest) => Promise<NativeAppOpenTarget>;
  openApp?: (app: NativeAppOpenTarget, isCurrent: () => boolean) => void | Promise<void>;
  openChat?: (request: NativeAppOpenChatRequest, signal: AbortSignal, isCurrent: () => boolean) => Promise<void>;
  maxSenders?: number;
  getSenderLifecycle?: (senderId: number) => NativeAppDocumentLifecycle | undefined;
}

interface NativeAppDocumentLifecycle {
  isDestroyed(): boolean;
  send?(channel: string, payload: unknown): void;
  on(event: "did-start-navigation", listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void): unknown;
  on(event: "destroyed", listener: () => void): unknown;
  removeListener(event: "did-start-navigation", listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void): unknown;
  removeListener(event: "destroyed", listener: () => void): unknown;
}

interface NativeAppRegistration {
  binding: NativeAppOsLoad["binding"];
  appOs?: NativeAppOsLoad;
  appIdentity: string; routeSlug: string; gatewayOrigin: string; authGeneration: number;
  controller: AbortController; openWindow: number; openCount: number; dispose?: () => void;
}

export interface NativeAppSender {
  id: number;
  url: string;
}

interface NativeAppQueryRequesterOptions {
  getGatewayOrigin: () => string;
  getToken: () => string | null;
  fetchFn?: typeof fetch;
  installBrowserSessionCookie?: (headers: string[], origin: string, isCurrent: () => boolean) => Promise<void>;
  getAuthGeneration?: () => number;
}

export async function readBoundedJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_APP_DATABASE_REPLY_BYTES) {
    throw new Error("database response too large");
  }
  if (!response.body) return null;

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let chunkCount = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (++chunkCount > MAX_APP_RESPONSE_CHUNKS) {
        await reader.cancel();
        throw new Error("too many database response chunks");
      }
      length += value.byteLength;
      if (length > MAX_APP_DATABASE_REPLY_BYTES) {
        await reader.cancel();
        throw new Error("database response too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

export function createNativeAppQueryRequester(
  options: NativeAppQueryRequesterOptions,
): (slug: string, query: NativeAppQuery) => Promise<unknown> {
  const fetchFn = options.fetchFn ?? fetch;
  return async (slug, rawQuery) => {
    if (!isSafeAppIdentity(slug)) throw new Error("invalid app identity");
    const query = NativeAppQuerySchema.parse(rawQuery);
    const token = options.getToken();
    if (!token) throw new Error("desktop authentication required");
    const origin = new URL(options.getGatewayOrigin());
    if (origin.protocol !== "https:" && origin.protocol !== "http:") {
      throw new Error("invalid gateway origin");
    }
    const body = JSON.stringify({ app: slug, ...query });
    if (new TextEncoder().encode(body).byteLength > MAX_APP_DATABASE_REQUEST_BYTES) throw new Error("database request too large");

    const response = await fetchFn(new URL("/api/bridge/query", origin).toString(), {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`database request failed (${response.status})`);
    return parseQueryResponse(query, await readBoundedJson(response));
  };
}

export function createNativeAppCollaborationRequester(options: NativeAppQueryRequesterOptions & {
  legacyRequest: (slug: string, query: NativeAppQuery) => Promise<unknown>;
}): (slug: string, request: NativeAppCollaborationRequest) => Promise<unknown> {
  const fetchFn = options.fetchFn ?? fetch;
  return async (slug, raw) => {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(slug)) throw new Error("Collaboration unavailable");
    const request = NativeAppCollaborationRequestSchema.parse(raw);
    const token = options.getToken();
    if (!token) throw new Error("desktop authentication required");
    const origin = new URL(options.getGatewayOrigin());
    if (origin.protocol !== "https:" && origin.protocol !== "http:") throw new Error("invalid gateway origin");
    const generation = options.getAuthGeneration?.();
    const isCurrent = () => options.getToken() === token && new URL(options.getGatewayOrigin()).toString() === origin.toString()
      && options.getAuthGeneration?.() === generation;
    const endpoint = new URL(`/api/collaboration/apps/${encodeURIComponent(slug)}/owner-bridge`, origin).toString();
    const getState = async () => {
      const response = await fetchFn(endpoint, { method: "GET", redirect: "error",
        headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!response.ok) throw new Error("Collaboration unavailable");
      const state = NativeAppCollaborationStateSchema.parse(await readBoundedJson(response));
      if (!isCurrent()) throw new Error("Collaboration unavailable");
      return state;
    };
    if (request.kind === "state") return getState();
    const state = await getState();
    if (!isCurrent()) throw new Error("Collaboration unavailable");
    if (request.kind === "mutate" && request.scopeId !== (state.participant?.scopeId ?? null)) {
      throw new NativeAppCollaborationError("forbidden");
    }
    const action = { ...request.action, app: slug };
    if (!state.participant) {
      const legacyAction = { ...request.action };
      delete legacyAction.app;
      const legacy = NativeAppQuerySchema.parse(legacyAction);
      const result = await options.legacyRequest(slug, legacy);
      if (!isCurrent()) throw new Error("Collaboration unavailable");
      return request.kind === "query"
        ? { result: legacy.action === "count" ? (result as { count: number }).count : result, revision: "0" }
        : { result, revision: "0", replayed: false };
    }
    const body = request.kind === "query" ? { action } : {
      action, clientRequestId: request.clientRequestId, expectedRevision: request.expectedRevision, scopeId: request.scopeId,
    };
    const response = await fetchFn(endpoint, { method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) {
      const failure = await readBoundedJson(response).catch((error: unknown) => {
        console.warn("[native-app-bridge] error response unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      });
      const code = CollaborationSafeErrorCodeSchema.safeParse(
        failure && typeof failure === "object" && "code" in failure ? failure.code : undefined);
      throw new NativeAppCollaborationError(code.success ? code.data : "unavailable");
    }
    const value = await readBoundedJson(response);
    if (!isCurrent()) throw new Error("Collaboration unavailable");
    if (request.kind === "query") return CollaborativeAppQueryResponseSchema.parse(value);
    const mutation = CollaborationAppActionResponseSchema.parse(value);
    return { ...mutation, revision: String(mutation.revision) };
  };
}

export function createNativeAppGatewayRequester(
  options: NativeAppQueryRequesterOptions,
): (slug: string, request: NativeAppGatewayRequest, routeSlug?: string) => Promise<unknown> {
  const fetchFn = options.fetchFn ?? fetch;
  return async (slug, rawRequest, routeSlug = slug) => {
    const request = NativeAppGatewayRequestSchema.parse(rawRequest);
    if (!isAllowedNativeAppGatewayRequest(slug, routeSlug, request)) throw new Error("not authorized");
    const token = options.getToken();
    if (!token) throw new Error("desktop authentication required");
    const generation = options.getAuthGeneration?.();
    const origin = new URL(options.getGatewayOrigin());
    if (origin.protocol !== "https:" && origin.protocol !== "http:") {
      throw new Error("invalid gateway origin");
    }
    const isCurrent = () => options.getToken() === token && new URL(options.getGatewayOrigin()).toString() === origin.toString()
      && options.getAuthGeneration?.() === generation;
    if (nativeBrowserProduct(slug, routeSlug) && request.url === "/api/apps/browser-lab/session") {
      if (!options.installBrowserSessionCookie) throw new Error("browser session unavailable");
      return renewBrowserProductSession({ origin: origin.toString(), token, isCurrent, fetchFn,
        install: options.installBrowserSessionCookie });
    }
    const response = await fetchFn(new URL(request.url, origin).toString(), {
      method: request.init?.method ?? "GET",
      redirect: "error",
      headers: { authorization: `Bearer ${token}`, ...(request.init?.method === "POST" ? { "content-type": "application/json" } : {}),
        ...(nativeBrowserProduct(slug, routeSlug) && request.url === "/api/browser/setup/retry" ? { origin: origin.origin } : {}) },
      ...(request.init?.body !== undefined ? { body: request.init.body } : {}),
      signal: AbortSignal.timeout(nativeAppGatewayTimeout(request)),
    });
    if (!response.ok) throw new Error(`gateway request failed (${response.status})`);
    const value = await readBoundedJson(response);
    if (nativeBrowserProduct(slug, routeSlug) && !isCurrent()) throw new Error("Browser authentication changed");
    return value;
  };
}

function isSenderAtApp(sender: NativeAppSender, origin: string, slug: string): boolean {
  try {
    const url = new URL(sender.url);
    return url.origin === new URL(origin).origin
      && (url.pathname === `/apps/${slug}` || url.pathname.startsWith(`/apps/${slug}/`));
  } catch {
    return false;
  }
}

export class NativeAppBridge {
  private readonly senders = new Map<number, NativeAppRegistration>();
  /** Views whose first document already started to load. */
  private readonly startedLoads = new WeakSet<NativeAppOsLoad>();
  /** Documents with an installation read on its way after their read before the load failed. One each, however often they call. */
  private readonly unboundReads = new WeakSet<NativeAppRegistration>();
  private generateWindow = 0;
  private generateCount = 0;
  private pendingOpens = 0;
  private pendingChatOpens = 0;
  private pendingCapabilities = 0;
  private readonly options: NativeAppBridgeOptions;

  async initialParticipant(slug: string) {
    if (!this.options.collaborationRequest) return null;
    const state = await this.options.collaborationRequest(slug, { kind: "state" });
    return NativeAppCollaborationStateSchema.parse(state).participant;
  }
  private readonly maxSenders: number;

  constructor(options: NativeAppBridgeOptions) {
    if (!options.authGeneration) throw new Error("Authentication scope is required");
    if (!options.generate) throw new Error("Kernel task dispatcher is required");
    if (!options.aiRequest) throw new Error("AI requester is required");
    this.options = options;
    this.maxSenders = Math.max(1, Math.min(options.maxSenders ?? DEFAULT_MAX_SENDERS, DEFAULT_MAX_SENDERS));
  }

  /** Which installation the slug names now. Read it before loading the app's document. */
  async readAppOsBinding(routeSlug: string): Promise<NativeAppOsLoad["binding"]> {
    return await this.options.appOs?.readBinding(routeSlug) ?? null;
  }

  /**
   * The page reloaded itself, which cannot be held back. Its document keeps the
   * view's installation, and the view is made again when there is another one.
   */
  private async checkReload(senderId: number, identity: NativeAppRegistration, appOs: NativeAppOsLoad): Promise<void> {
    const settle = appOs.beginRead?.();
    const next = await this.readAppOsBinding(identity.routeSlug);
    if (settle && !settle(next)) return;
    if (!next?.installation || next.installation === identity.binding?.installation || this.senders.get(senderId) !== identity) return;
    appOs.onReplaced(next);
  }

  register(senderId: number, appIdentity: string, routeSlug = appIdentity, appOs?: NativeAppOsLoad): void {
    if (
      !Number.isSafeInteger(senderId)
      || senderId < 1
      || !isSafeAppIdentity(appIdentity)
      || !isSafeAppIdentity(routeSlug)
    ) {
      throw new Error("invalid app bridge identity");
    }
    this.removeSender(senderId);
    const lifetime = this.options.getSenderLifecycle?.(senderId);
    if (this.options.getSenderLifecycle && (!lifetime || lifetime.isDestroyed())) throw new Error("App document is unavailable");
    const identity: NativeAppRegistration = { binding: appOs?.binding ?? null, ...(appOs ? { appOs } : {}), appIdentity, routeSlug, gatewayOrigin: new URL(this.options.gatewayOrigin()).origin, authGeneration: this.options.authGeneration(), controller: new AbortController(), openWindow: 0, openCount: 0 };
    if (lifetime) {
      const navigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (!details.isMainFrame || details.isSameDocument) return;
        const previous = this.senders.get(senderId);
        if (!previous || previous.dispose !== dispose) return;
        previous.controller.abort();
        // Keep the trusted app registration, but never share cancellation or
        // late-result authority between documents. Pending slots drain normally.
        const next = { ...previous, controller: new AbortController() };
        this.senders.set(senderId, next);
        if (appOs && this.startedLoads.has(appOs)) {
          void this.checkReload(senderId, next, appOs)
            .catch((error: unknown) => console.warn("[native-app-bridge] app view not replaced", error instanceof Error ? error.name : "UnknownError"));
        } else if (appOs) this.startedLoads.add(appOs);
      };
      const destroyed = () => this.unregister(senderId);
      const dispose = () => {
        lifetime.removeListener("did-start-navigation", navigation);
        lifetime.removeListener("destroyed", destroyed);
      };
      identity.dispose = dispose;
      lifetime.on("did-start-navigation", navigation);
      lifetime.on("destroyed", destroyed);
    }
    this.senders.set(senderId, identity);
    while (this.senders.size > this.maxSenders) {
      const oldest = this.senders.keys().next().value as number | undefined;
      if (oldest === undefined) break;
      this.removeSender(oldest);
    }
    this.syncDataChanges();
  }

  unregister(senderId: number): void {
    this.removeSender(senderId);
    this.syncDataChanges();
  }

  /** A sign-in notification can arrive after a view has already registered under the new credential. */
  clear(keepGeneration?: number): void {
    const origin = keepGeneration === undefined ? undefined : new URL(this.options.gatewayOrigin()).origin;
    for (const [senderId, identity] of this.senders) {
      if (identity.authGeneration !== keepGeneration || identity.gatewayOrigin !== origin) this.removeSender(senderId);
    }
    this.syncDataChanges();
  }

  private removeSender(senderId: number): void {
    const identity = this.senders.get(senderId);
    identity?.controller.abort();
    identity?.dispose?.();
    this.senders.delete(senderId);
  }

  /** Keeps the change subscription open, for the current sign-in, exactly while app views exist. */
  private syncDataChanges(): void {
    const session = this.senders.size > 0 ? `${this.options.authGeneration()}|${this.options.gatewayOrigin()}` : null;
    this.options.dataChanges?.update(session, (change) => this.publishDataChange(change));
  }

  /**
   * Sends a gateway `data:change` to every current view of the changed app,
   * named by its own identity as the web shell does. One failed view does not
   * stop delivery to the rest.
   */
  publishDataChange(rawChange: unknown): void {
    const change = AppDataChangeSchema.safeParse(rawChange);
    if (!change.success) return;
    const generation = this.options.authGeneration();
    const origin = new URL(this.options.gatewayOrigin()).origin;
    for (const [senderId, identity] of this.senders) {
      if (identity.authGeneration !== generation || identity.gatewayOrigin !== origin) continue;
      if (!isAppDataChangeForIdentity(identity.appIdentity, change.data.app)) continue;
      const view = this.options.getSenderLifecycle?.(senderId);
      if (!view?.send || view.isDestroyed()) continue;
      try { view.send(APP_DATA_CHANGE_CHANNEL, { app: identity.appIdentity, key: change.data.key }); }
      catch (error: unknown) {
        console.warn("[native-app-bridge] data change delivery failed", error instanceof Error ? error.name : "UnknownError");
      }
    }
  }

  async query(sender: NativeAppSender, rawQuery: unknown): Promise<unknown> {
    const identity = this.senders.get(sender.id);
    if (!identity || identity.authGeneration !== this.options.authGeneration() || !isSenderAtApp(sender, this.options.gatewayOrigin(), identity.routeSlug)) {
      throw new Error("not authorized");
    }
    const parsed = NativeAppQuerySchema.safeParse(rawQuery);
    if (!parsed.success) throw new Error("invalid request");
    return this.options.request(identity.appIdentity, parsed.data);
  }

  async collaboration(sender: NativeAppSender, rawRequest: unknown): Promise<unknown> {
    const identity = this.authorizeCapability(sender);
    if (!this.options.collaborationRequest) throw new Error("Collaboration unavailable");
    const request = NativeAppCollaborationRequestSchema.parse(rawRequest);
    const result = await this.options.collaborationRequest(identity.routeSlug, request);
    if (this.authorizeCapability(sender) !== identity) throw new Error("not authorized");
    return result;
  }

  async gatewayFetch(sender: NativeAppSender, rawRequest: unknown): Promise<unknown> {
    const identity = this.senders.get(sender.id);
    if (
      !identity || identity.authGeneration !== this.options.authGeneration()
      || !isSenderAtApp(sender, this.options.gatewayOrigin(), identity.routeSlug)
    ) throw new Error("not authorized");
    const parsed = NativeAppGatewayRequestSchema.safeParse(rawRequest);
    if (!parsed.success || !isAllowedNativeAppGatewayRequest(identity.appIdentity, identity.routeSlug, parsed.data)) throw new Error("invalid request");
    return nativeBrowserProduct(identity.appIdentity, identity.routeSlug)
      ? this.options.gatewayRequest(identity.appIdentity, parsed.data, identity.routeSlug)
      : this.options.gatewayRequest(identity.appIdentity, parsed.data);
  }

  async aiGenerate(sender: NativeAppSender, rawInput: unknown): Promise<unknown> {
    const identity = this.authorizeCapability(sender);
    const input = AppAiInputSchema.parse(rawInput);
    if (this.pendingCapabilities >= 32) throw new Error("App requests are busy");
    this.pendingCapabilities++;
    try {
      const result = await this.options.aiRequest(identity.appIdentity, input, identity.controller.signal);
      if (this.authorizeCapability(sender) !== identity) throw new Error("not authorized");
      return result;
    } finally { this.pendingCapabilities--; }
  }

  private authorizeCapability(sender: NativeAppSender) {
    const identity = this.senders.get(sender.id);
    if (!identity || !this.isAuthorized(sender, identity)) throw new Error("not authorized");
    return identity;
  }

  private isAuthorized(sender: NativeAppSender, identity: NativeAppRegistration): boolean {
    return identity.authGeneration === this.options.authGeneration()
      && identity.gatewayOrigin === new URL(this.options.gatewayOrigin()).origin
      && isSenderAtApp(sender, identity.gatewayOrigin, identity.routeSlug);
  }

  async capability(sender: NativeAppSender, rawInput: unknown): Promise<unknown> {
    const identity = this.authorizeCapability(sender);
    if (!this.options.capabilityRequest) throw new Error("Capability requester is required");
    const input = AppCapabilityInputSchema.parse(rawInput);
    if (this.pendingCapabilities >= 32) throw new Error("App requests are busy");
    this.pendingCapabilities++;
    try {
      const result = await this.options.capabilityRequest(identity.appIdentity, input, identity.controller.signal);
      if (this.authorizeCapability(sender) !== identity) throw new Error("not authorized");
      return result;
    } finally { this.pendingCapabilities--; }
  }

  async aiRoutes(sender: NativeAppSender): Promise<unknown> {
    const identity = this.authorizeCapability(sender);
    if (!this.options.aiRoutesRequest) throw new Error("AI route requester is required");
    if (this.pendingCapabilities >= 32) throw new Error("App requests are busy");
    this.pendingCapabilities++;
    try {
      const result = await this.options.aiRoutesRequest(identity.appIdentity, identity.controller.signal);
      if (this.authorizeCapability(sender) !== identity) throw new Error("not authorized");
      return result;
    } finally { this.pendingCapabilities--; }
  }

  /** The sender's registration now, and whether it still is the current one later. */
  private appOsDocument(sender: NativeAppSender): NativeAppOsDocument {
    const identity = this.authorizeCapability(sender);
    const isCurrent = () => this.senders.get(sender.id) === identity && this.isAuthorized(sender, identity);
    return {
      identity, viewerId: String(sender.id), isCurrent,
      onUnbound: () => {
        if (!identity.appOs || !isCurrent() || this.unboundReads.has(identity)) return;
        this.unboundReads.add(identity);
        void this.checkReload(sender.id, identity, identity.appOs)
          .catch((error: unknown) => console.warn("[native-app-bridge] app view not replaced", error instanceof Error ? error.name : "UnknownError"))
          .finally(() => this.unboundReads.delete(identity));
      },
    };
  }

  /** Delivery may wait for a reopened main window. */
  async generate(sender: NativeAppSender, rawContext: unknown): Promise<void> {
    const document = this.appOsDocument(sender);
    if (!this.options.appOs) throw new Error("App task admission is unavailable");
    const context = AppGenerateContextSchema.parse(rawContext);
    const text = AppGenerateContextSchema.parse(appTaskText(document.identity.appIdentity, context));
    const now = Date.now();
    if (now - this.generateWindow >= 60_000) { this.generateWindow = now; this.generateCount = 0; }
    if (this.generateCount >= 10) throw new Error("App task rate limit exceeded");
    // A task that still waits holds a place. A refused one gives it back, unless its minute is over.
    const window = this.generateWindow;
    this.generateCount++;
    let started = false;
    try { started = await this.options.appOs.submitTask(document, text) && document.isCurrent(); }
    finally { if (!started && window === this.generateWindow) this.generateCount--; }
    if (!started) throw new Error("App task refused");
    await this.options.generate(document.identity.appIdentity, context, document.isCurrent);
  }

  async openApp(sender: NativeAppSender, rawRequest: unknown): Promise<void> {
    const identity = this.senders.get(sender.id);
    const authorized = () => !!identity && this.senders.get(sender.id) === identity
      && identity.authGeneration === this.options.authGeneration()
      && isSenderAtApp(sender, this.options.gatewayOrigin(), identity.routeSlug);
    if (!identity || !authorized()) throw new Error("not authorized");
    if (!this.options.resolveApp || !this.options.openApp) throw new Error("App launch dependency is unavailable");
    const request = NativeAppOpenRequestSchema.parse(rawRequest);
    const now = Date.now();
    if (now - identity.openWindow >= 60_000) { identity.openWindow = now; identity.openCount = 0; }
    if (identity.openCount >= 10 || this.pendingOpens >= 8) throw new Error("App launch rate limit exceeded");
    identity.openCount++;
    this.pendingOpens++;
    try {
      const productIdentity = request.path === "matrix-app:matrix-browser" ? "matrix-browser"
        : request.path === "matrix-app:matrix-cloud-desktop" ? "matrix-cloud-desktop" : null;
      const product = productIdentity && nativeBrowserProduct(identity.appIdentity, identity.routeSlug)
        ? nativeBrowserProduct(productIdentity, "browser-lab") : null;
      const app = NativeAppOpenTargetSchema.parse(product && productIdentity
        ? { slug: "browser-lab", appIdentity: productIdentity, name: product.name }
        : await this.options.resolveApp(request));
      if (!authorized()) throw new Error("not authorized");
      await this.options.openApp(app, authorized);
    } finally {
      this.pendingOpens--;
    }
  }

  async openChat(sender: NativeAppSender, rawRequest: unknown): Promise<void> {
    const identity = this.senders.get(sender.id);
    const authorized = () => !!identity && this.senders.get(sender.id) === identity
      && identity.authGeneration === this.options.authGeneration()
      && isSenderAtApp(sender, this.options.gatewayOrigin(), identity.routeSlug);
    if (!identity || !authorized()) throw new Error("not authorized");
    if (!this.options.openChat) throw new Error("Chat navigation dependency is unavailable");
    const request = NativeAppOpenChatRequestSchema.parse(rawRequest);
    const now = Date.now();
    if (now - identity.openWindow >= 60_000) { identity.openWindow = now; identity.openCount = 0; }
    if (identity.openCount >= 10 || this.pendingChatOpens >= 1) throw new Error("Chat navigation rate limit exceeded");
    identity.openCount++;
    this.pendingChatOpens++;
    try {
      await this.options.openChat(request, identity.controller.signal, authorized);
      if (!authorized()) throw new Error("not authorized");
    } finally {
      this.pendingChatOpens--;
    }
  }

  registerIpc(ipcMain: Pick<IpcMain, "handle"> & Partial<Pick<IpcMain, "on">>): void {
    if (this.options.appOs) {
      if (!ipcMain.on) throw new Error("App OS channel is required");
      registerNativeAppOsIpc({ on: ipcMain.on.bind(ipcMain) }, this.options.appOs, (sender) => this.appOsDocument(sender));
    }
    if (this.options.collaborationRequest) ipcMain.handle(NATIVE_APP_COLLABORATION_CHANNEL, async (event: IpcMainInvokeEvent, rawRequest: unknown) => {
      try {
        if (event.senderFrame !== event.sender.mainFrame) throw new Error("not authorized");
        return await this.collaboration({ id: event.sender.id, get url() {
          if (event.senderFrame !== event.sender.mainFrame || event.sender.isDestroyed()) return "";
          return event.sender.getURL();
        } }, rawRequest);
      } catch (error: unknown) {
        console.warn("[native-app-bridge] collaboration failed", error instanceof Error ? error.name : "UnknownError");
        return { [NATIVE_COLLABORATION_ERROR_KEY]: error instanceof NativeAppCollaborationError ? error.code : "unavailable" };
      }
    });
    if (this.options.capabilityRequest || this.options.aiRoutesRequest) {
      if (!this.options.capabilityRequest || !this.options.aiRoutesRequest) throw new Error("App capability dependencies are required");
      registerNativeAppCapabilityIpc(ipcMain, {
        capability: (sender, input) => this.capability(sender, input),
        aiRoutes: (sender) => this.aiRoutes(sender),
      });
    }
    if (this.options.filesRequest) registerNativeAppFilesIpc(ipcMain, this.options.filesRequest, (sender) => this.authorizeCapability(sender));
    if (this.options.dataRequest) registerNativeAppDataIpc(ipcMain, this.options.dataRequest, (sender) => this.authorizeCapability(sender));
    if (this.options.resolveApp || this.options.openApp) {
      if (!this.options.resolveApp || !this.options.openApp) throw new Error("App launch dependencies are required");
      ipcMain.handle(NATIVE_APP_OPEN_CHANNEL, async (event: IpcMainInvokeEvent, rawRequest: unknown) => {
        try {
          if (event.senderFrame !== event.sender.mainFrame) throw new Error("not authorized");
          await this.openApp({ id: event.sender.id, get url() {
            if (event.senderFrame !== event.sender.mainFrame || event.sender.isDestroyed()) return "";
            return event.sender.getURL();
          } }, rawRequest);
          return { ok: true };
        } catch (error: unknown) {
          console.warn("[native-app-bridge] launch failed:", error instanceof Error ? error.name : "UnknownError");
          throw new Error("App launch is unavailable");
        }
      });
    }
    if (this.options.openChat) {
      ipcMain.handle(NATIVE_APP_OPEN_CHAT_CHANNEL, async (event: IpcMainInvokeEvent, rawRequest: unknown) => {
        try {
          if (event.senderFrame !== event.sender.mainFrame) throw new Error("not authorized");
          await this.openChat({ id: event.sender.id, get url() {
            if (event.senderFrame !== event.sender.mainFrame || event.sender.isDestroyed()) return "";
            return event.sender.getURL();
          } }, rawRequest);
          return { ok: true };
        } catch (error: unknown) {
          console.warn("[native-app-bridge] Chat navigation failed:", error instanceof Error ? error.name : "UnknownError");
          throw new Error("Chat navigation is unavailable");
        }
      });
    }
    ipcMain.handle(APP_GENERATE_CHANNEL, async (event: IpcMainInvokeEvent, rawContext: unknown) => {
      try {
        if (event.senderFrame !== event.sender.mainFrame) throw new Error("not authorized");
        await this.generate({ id: event.sender.id, get url() {
          if (event.senderFrame !== event.sender.mainFrame || event.sender.isDestroyed()) return "";
          return event.sender.getURL();
        } }, rawContext);
        return { ok: true };
      } catch (error) {
        console.warn("[native-app-bridge] task failed:", error instanceof Error ? error.name : "UnknownError");
        throw new Error("App task is unavailable");
      }
    });
    ipcMain.handle(APP_AI_CHANNEL, async (event: IpcMainInvokeEvent, rawInput: unknown) => {
      try {
        if (event.senderFrame !== event.sender.mainFrame) throw new Error("not authorized");
        return await this.aiGenerate({ id: event.sender.id, get url() {
          if (event.senderFrame !== event.sender.mainFrame || event.sender.isDestroyed()) return "";
          return event.sender.getURL();
        } }, rawInput);
      } catch (error) {
        console.warn("[native-app-bridge] AI request failed:", error instanceof Error ? error.name : "UnknownError");
        throw new Error("App AI is unavailable");
      }
    });
    ipcMain.handle(NATIVE_APP_GATEWAY_CHANNEL, async (event: IpcMainInvokeEvent, rawRequest: unknown) => {
      try {
        if (event.senderFrame !== event.sender.mainFrame) throw new Error("not authorized");
        return await this.gatewayFetch({ id: event.sender.id, url: event.sender.getURL() }, rawRequest);
      } catch (error: unknown) {
        console.warn("[native-app-bridge] activity request failed:",
          error instanceof Error ? error.message : String(error));
        throw new Error("app gateway request failed");
      }
    });
    ipcMain.handle(NATIVE_APP_QUERY_CHANNEL, async (event: IpcMainInvokeEvent, rawQuery: unknown) => {
      try {
        if (event.senderFrame !== event.sender.mainFrame) throw new Error("not authorized");
        return await this.query({ id: event.sender.id, url: event.sender.getURL() }, rawQuery);
      } catch (error: unknown) {
        console.warn(
          "[native-app-bridge] query failed:",
          error instanceof Error ? error.message : String(error),
        );
        throw new Error("app database request failed");
      }
    });
  }
}
