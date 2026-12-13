import { APP_GENERATE_CHANNEL, AppGenerateContextSchema, APP_AI_CHANNEL, CollaborationSafeErrorCodeSchema, MAX_APP_DATABASE_REPLY_BYTES, MAX_APP_DATABASE_REQUEST_BYTES, MAX_APP_RESPONSE_CHUNKS, AppAiInputSchema, AppCapabilityInputSchema, type AppCapabilityInput, type AppAiInput } from "@matrix-os/contracts";
import type { IpcMain, IpcMainInvokeEvent } from "electron";
import { registerNativeAppCapabilityIpc } from "./native-app-capabilities";
import { registerNativeAppFilesIpc, type NativeAppFilesRequester } from "./native-app-files";
import { registerNativeAppOfficeHomeIpc, type NativeAppOfficeHomeRequester } from "./native-app-office-home";
import { registerNativeAppDataIpc, type NativeAppDataRequester } from "./native-app-data";
import type { NativeAppDataChangeStream } from "./native-app-data-changes";
import {
  APP_DATA_CHANGE_CHANNEL, AcceptChoreSwapResultSchema, AppDataChangeSchema, isAppDataChangeForIdentity, isPersonalAppWriteAction,
  MergePeopleResultSchema, PersonalWritesAvailabilitySchema,
} from "@matrix-os/contracts/app-data";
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
import { CollaborationAppActionResponseSchema, CollaborativeAppQueryResponseSchema, parseSettingsConnectLink, type SettingsConnectLink } from "@matrix-os/contracts";

import {
  NATIVE_APP_GATEWAY_CHANNEL,
  NativeAppGatewayRequestSchema,
  isAllowedNativeAppGatewayRequest,
  nativeAppGatewayStarterIdentity,
  nativeAppGatewayTimeout,
  type NativeAppGatewayRequest,
} from "../../shared/native-app-gateway";
import { isVerifiedStarterProvenance, starterProvenancePath } from "@matrix-os/contracts/app-gallery-bridge-policy";

const STARTER_PROVENANCE_TIMEOUT_MS = 5_000;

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
      case "personalWritesAvailable":
        return PersonalWritesAvailabilitySchema;
      case "mergePeople":
        return MergePeopleResultSchema;
      case "acceptChoreSwap":
        return AcceptChoreSwapResultSchema;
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
  /** `isCurrent` reports whether the same registered app document, under the same session, still asks. */
  generate: (app: string, context: string, isCurrent: () => boolean) => void | Promise<void>;
  aiRequest: (slug: string, input: AppAiInput, signal?: AbortSignal) => Promise<unknown>;
  capabilityRequest?: (app: string, input: AppCapabilityInput, signal?: AbortSignal) => Promise<unknown>;
  aiRoutesRequest?: (app: string, signal?: AbortSignal) => Promise<unknown>;
  filesRequest?: NativeAppFilesRequester;
  officeHomeRequest?: NativeAppOfficeHomeRequester;
  dataRequest?: NativeAppDataRequester;
  /** The gateway `data:change` subscription, held open while any app view is registered. */
  dataChanges?: NativeAppDataChangeStream;
  request: (slug: string, query: NativeAppQuery) => Promise<unknown>;
  collaborationRequest?: (slug: string, request: NativeAppCollaborationRequest) => Promise<unknown>;
  gatewayRequest: (slug: string, request: NativeAppGatewayRequest, routeSlug?: string) => Promise<unknown>;
  gatewayOrigin: () => string;
  resolveApp?: (request: NativeAppOpenRequest) => Promise<NativeAppOpenTarget>;
  openApp?: (app: NativeAppOpenTarget, isCurrent: () => boolean) => void | Promise<void>;
  /** D29: Settings › Connect Apps with a service, the only Settings link an app may open. */
  openSettings?: (link: SettingsConnectLink, isCurrent: () => boolean) => void | Promise<void>;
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
    if ((query.action === "mergePeople" && slug !== "brain-people")
      || (query.action === "acceptChoreSwap" && slug !== "chores")
      || (query.action === "personalWritesAvailable" && slug !== "brain-people" && slug !== "chores")) {
      throw new Error("Personal writes unavailable");
    }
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
    const starter = nativeAppGatewayStarterIdentity(slug, routeSlug, request);
    if (!starter && !isAllowedNativeAppGatewayRequest(slug, routeSlug, request)) throw new Error("not authorized");
    const token = options.getToken();
    if (!token) throw new Error("desktop authentication required");
    const generation = options.getAuthGeneration?.();
    const origin = new URL(options.getGatewayOrigin());
    if (origin.protocol !== "https:" && origin.protocol !== "http:") {
      throw new Error("invalid gateway origin");
    }
    const isCurrent = () => options.getToken() === token && new URL(options.getGatewayOrigin()).toString() === origin.toString()
      && options.getAuthGeneration?.() === generation;
    if (starter) {
      // The owner inventory is for the bundled starter, not for whatever app holds its slug: the
      // gateway says which one this folder is. No answer, or any other answer, is a refusal.
      const provenance = await fetchFn(new URL(starterProvenancePath(starter), origin).toString(), {
        method: "GET", redirect: "error", headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(STARTER_PROVENANCE_TIMEOUT_MS),
      });
      const verifiedStarter = provenance.ok && isVerifiedStarterProvenance(await readBoundedJson(provenance));
      if (!isCurrent() || !isAllowedNativeAppGatewayRequest(slug, routeSlug, request, { verifiedStarter })) throw new Error("not authorized");
    }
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

  register(senderId: number, appIdentity: string, routeSlug = appIdentity): void {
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
    const identity: NativeAppRegistration = { appIdentity, routeSlug, gatewayOrigin: new URL(this.options.gatewayOrigin()).origin, authGeneration: this.options.authGeneration(), controller: new AbortController(), openWindow: 0, openCount: 0 };
    if (lifetime) {
      const navigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
        if (!details.isMainFrame || details.isSameDocument) return;
        const previous = this.senders.get(senderId);
        if (!previous || previous.dispose !== dispose) return;
        previous.controller.abort();
        // Keep the trusted app registration, but never share cancellation or
        // late-result authority between documents. Pending slots drain normally.
        this.senders.set(senderId, { ...previous, controller: new AbortController() });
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

  clear(): void {
    for (const senderId of this.senders.keys()) this.removeSender(senderId);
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
    if (isPersonalAppWriteAction(parsed.data.action)) {
      const result = await this.options.request(identity.appIdentity, parsed.data);
      if (this.authorizeCapability(sender) !== identity) throw new Error("not authorized");
      return result;
    }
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
    // A starter's inventory read is authorized by the requester, once the gateway vouched for it.
    if (!parsed.success || (!nativeAppGatewayStarterIdentity(identity.appIdentity, identity.routeSlug, parsed.data)
      && !isAllowedNativeAppGatewayRequest(identity.appIdentity, identity.routeSlug, parsed.data))) throw new Error("invalid request");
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
    if (!identity || identity.authGeneration !== this.options.authGeneration()
      || identity.gatewayOrigin !== new URL(this.options.gatewayOrigin()).origin
      || !isSenderAtApp(sender, identity.gatewayOrigin, identity.routeSlug)) throw new Error("not authorized");
    return identity;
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

  /** Validation and rate limits fail synchronously; delivery may wait for a reopened main window. */
  generate(sender: NativeAppSender, rawContext: unknown): void | Promise<void> {
    const identity = this.senders.get(sender.id);
    const authorized = () => !!identity && this.senders.get(sender.id) === identity
      && identity.authGeneration === this.options.authGeneration()
      && isSenderAtApp(sender, this.options.gatewayOrigin(), identity.routeSlug);
    if (!identity || !authorized()) {
      throw new Error("not authorized");
    }
    const context = AppGenerateContextSchema.parse(rawContext);
    const now = Date.now();
    if (now - this.generateWindow >= 60_000) { this.generateWindow = now; this.generateCount = 0; }
    if (this.generateCount >= 10) throw new Error("App task rate limit exceeded");
    this.generateCount++;
    return this.options.generate(identity.appIdentity, context, authorized);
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
      const settings = parseSettingsConnectLink(request.path);
      if (settings) {
        if (!this.options.openSettings) throw new Error("Settings navigation is unavailable");
        await this.options.openSettings(settings, authorized);
        return;
      }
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

  registerIpc(ipcMain: Pick<IpcMain, "handle">): void {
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
    if (this.options.officeHomeRequest) registerNativeAppOfficeHomeIpc(ipcMain, this.options.officeHomeRequest, (sender) => this.authorizeCapability(sender));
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
