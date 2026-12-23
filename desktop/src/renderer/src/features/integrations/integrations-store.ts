// Integrations store: catalog + connected accounts from the gateway proxy
// routes /api/integrations*. Bounded, serializable state only (arrays, caps
// enforced by the parsers). All user-facing error strings go through the
// shared display boundary — upstream provider/platform text never renders.
import { create } from "zustand";
import { isMatrixOutlookConsentUrl } from "@matrix-os/contracts";
import { invoke } from "../../lib/operator";
import { FIGMA_DISCONNECT_MESSAGE, FIGMA_DISCONNECT_REQUIRED, FIGMA_SERVICE_ID } from "@matrix-os/contracts/figma-integration";
import { directIntegrationSyncService, GmailConnectionMethodSchema, PREVIEW_INTEGRATIONS_UNAVAILABLE_CODE, type GmailConnectionMethod } from "@matrix-os/contracts/integration-marketplace";
import { AppError, categoryMessage } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { toUserMessage } from "../../lib/errors";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import {
  isValidConnectionId,
  isValidServiceId,
  parseAvailableIntegrations,
  parseConnectedIntegrations,
  parseIntegrationConnectResponse,
  type IntegrationConnectResponse,
  type AvailableIntegration,
  type ConnectedIntegration,
} from "./types";

const BASE_PATH = "/api/integrations";
const AVAILABLE_PATH = `${BASE_PATH}/available`;
const SYNC_PATH = `${BASE_PATH}/sync`;
const CONNECT_PATH = `${BASE_PATH}/connect`;

export type IntegrationsStatus = "idle" | "loading" | "ready" | "unavailable" | "previewUnavailable" | "error";

interface IntegrationsState {
  available: AvailableIntegration[];
  connections: ConnectedIntegration[];
  // Identity of the account/computer client whose load produced `connections`
  // (null when empty or unknown). A reference token, not data: readers that
  // render connections outside this section compare it to the active client.
  connectionsSource: ApiClient | null;
  status: IntegrationsStatus;
  // Generic, display-safe copy (categoryMessage/toUserMessage output only).
  errorMessage: string | null;
  // Loads catalog + connections. A 404 from the proxy is a capability gate:
  // the runtime does not expose integrations, so the store goes "unavailable"
  // instead of "error". Omit the argument to use the active runtime client.
  refresh: (apiOverride?: ApiClient | null) => Promise<void>;
  // Connection settlement runs after the catalog loaded. Invalidate earlier
  // reads and restore that catalog without clearing its data or error message.
  cancelPendingRefresh: () => void;
  // Matrix consent reads owner inventory. Legacy consent polls /sync. "superseded" means the
  // account/computer changed mid-flight -- not a failure, and callers must not
  // show an error for it. Failures leave errorMessage alone; callers decide.
  syncNow: (apiOverride?: ApiClient | null, serviceId?: string, matrixConsent?: boolean) => Promise<"ok" | "failed" | "superseded">;
  // Starts the OAuth flow: returns the HTTPS consent URL to open externally,
  // or null after setting a generic errorMessage.
  startConnect: (serviceId: string, apiOverride?: ApiClient | null, connectionMethod?: GmailConnectionMethod, onResponse?: (response: IntegrationConnectResponse) => void, connectionId?: string) => Promise<string | null>;
  // Disconnects one account. On failure the connection stays in the list and
  // errorMessage holds generic copy (partial-failure safe).
  disconnect: (connectionId: string, apiOverride?: ApiClient | null) => Promise<boolean>;
  showError: (message: string) => void;
}

function resolveApi(apiOverride: ApiClient | null | undefined): ApiClient | null {
  if (apiOverride !== undefined) return apiOverride;
  return useConnection.getState().api;
}

function logWarn(scope: string, err: unknown): void {
  const category = err instanceof AppError
    ? err.category
    : err instanceof Error
      ? err.name
      : "Unknown error";
  console.warn(`[integrations] ${scope}:`, category);
}

function isPreviewUnavailable(error: unknown): boolean {
  return error instanceof AppError && error.httpStatus === 403 && error.detail === PREVIEW_INTEGRATIONS_UNAVAILABLE_CODE;
}

// Ordering guard for the catalog load only. Identity ("is this still the same
// account/computer?") is the SHARED runtime generation -- a per-store counter
// cannot express it, because a request that starts after an account change is
// the newest generation and would win while still carrying the old account's
// ApiClient.
let refreshSequence = 0;

export const useIntegrations = create<IntegrationsState>()((set) => ({
  available: [],
  connections: [],
  connectionsSource: null,
  status: "idle",
  errorMessage: null,

  cancelPendingRefresh: () => {
    refreshSequence += 1;
    set(state => state.status === "loading" ? { status: "ready" } : {});
  },

  refresh: async (apiOverride) => {
    const api = resolveApi(apiOverride);
    const runtimeGeneration = captureRuntimeGeneration();
    const sequence = ++refreshSequence;
    const superseded = (): boolean =>
      !isCurrentRuntimeGeneration(runtimeGeneration) || refreshSequence !== sequence;
    if (!api) {
      set({
        status: "error",
        errorMessage: categoryMessage("misconfigured"),
        available: [],
        connections: [],
        connectionsSource: null,
      });
      return;
    }
    set({ status: "loading", errorMessage: null });
    const [availableRes, connectionsRes] = await Promise.allSettled([
      api.get<unknown>(AVAILABLE_PATH),
      api.get<unknown>(BASE_PATH),
    ]);
    if (superseded()) return;
    if ([availableRes, connectionsRes].some(result => result.status === "rejected" && isPreviewUnavailable(result.reason))) {
      set({ status: "previewUnavailable", available: [], connections: [], connectionsSource: null, errorMessage: null });
      return;
    }
    if (availableRes.status === "rejected" || connectionsRes.status === "rejected") {
      const err = availableRes.status === "rejected" ? availableRes.reason : (connectionsRes as PromiseRejectedResult).reason;
      if (err instanceof AppError && err.category === "notFound") {
        set({ status: "unavailable", available: [], connections: [], connectionsSource: null, errorMessage: null });
        return;
      }
      logWarn("refresh failed", err);
      set({ status: "error", errorMessage: toUserMessage(err) });
      return;
    }
    set({
      status: "ready",
      available: parseAvailableIntegrations(availableRes.value),
      connections: parseConnectedIntegrations(connectionsRes.value),
      connectionsSource: api,
      errorMessage: null,
    });
  },

  syncNow: async (apiOverride, serviceId, matrixConsent) => {
    const api = resolveApi(apiOverride);
    if (!api) return "failed";
    // The connect poll holds one ApiClient for ~108s, so identity and ordering
    // both matter: a tick may carry an old client, while an older catalog load
    // may otherwise settle after this authoritative sync and overwrite it.
    const runtimeGeneration = captureRuntimeGeneration();
    const sequence = ++refreshSequence;
    const superseded = (): boolean =>
      !isCurrentRuntimeGeneration(runtimeGeneration) || refreshSequence !== sequence;
    try {
      const directService = directIntegrationSyncService(serviceId);
      const raw = matrixConsent ? await api.get<unknown>(BASE_PATH)
        : await api.post<unknown>(directService ? `${SYNC_PATH}?service=${directService}` : SYNC_PATH, {});
      if (superseded()) return "superseded";
      // Owns the terminal status when it supersedes an in-flight catalog load:
      // that load returns without writing one, so leaving status untouched
      // strands the panel on "loading" with no retry affordance.
      set({ status: "ready", connections: parseConnectedIntegrations(raw), connectionsSource: api, errorMessage: null });
      return "ok";
    } catch (err: unknown) {
      logWarn("sync failed", err);
      if (superseded()) return "superseded";
      // Same reason: never leave a superseded refresh's "loading" in place.
      set((state) => (state.status === "loading"
        ? { status: "error" as const, errorMessage: categoryMessage("server") }
        : {}));
      return "failed";
    }
  },

  startConnect: async (serviceId, apiOverride, connectionMethod, onResponse, connectionId) => {
    const api = resolveApi(apiOverride);
    if (!isValidServiceId(serviceId) || (connectionId && !isValidConnectionId(connectionId))
      || (connectionMethod && (serviceId !== "gmail" || !GmailConnectionMethodSchema.safeParse(connectionMethod).success))) {
      set({ errorMessage: categoryMessage("server") });
      return null;
    }
    if (!api) {
      set({ errorMessage: categoryMessage("misconfigured") });
      return null;
    }
    // Capture, do not bump: the consent URL this returns is opened externally,
    // so returning one minted for the previous account would walk the user
    // through linking a third-party account to a runtime they have left.
    const runtimeGeneration = captureRuntimeGeneration();
    try {
      const raw = await api.post<unknown>(CONNECT_PATH, { service: serviceId,
        ...(connectionId ? { connectionId } : {}), ...(connectionMethod ? { connectionMethod } : {}) });
      if (!isCurrentRuntimeGeneration(runtimeGeneration)) return null;
      const response = parseIntegrationConnectResponse(raw);
      const preview = connectionId && typeof window !== "undefined" && window.operator
        ? await invoke("app:get-preview", {}) : null;
      if (!isCurrentRuntimeGeneration(runtimeGeneration)) return null;
      if (!response || (connectionId && !isMatrixOutlookConsentUrl(serviceId, response.url,
        preview?.browserOrigin ?? import.meta.env.VITE_MATRIX_APP_ORIGIN))) {
        logWarn("connect returned no usable https url", new Error("invalid_connect_url"));
        set({ errorMessage: categoryMessage("server") });
        return null;
      }
      set({ errorMessage: null });
      onResponse?.(response);
      return response.url;
    } catch (err: unknown) {
      logWarn("connect failed", err);
      if (!isCurrentRuntimeGeneration(runtimeGeneration)) return null;
      if (isPreviewUnavailable(err)) {
        set({ status: "previewUnavailable", available: [], connections: [], connectionsSource: null, errorMessage: null });
        return null;
      }
      if (err instanceof AppError && err.category === "notFound") {
        set({ status: "unavailable", available: [], connections: [], connectionsSource: null, errorMessage: null });
        return null;
      }
      if (serviceId === FIGMA_SERVICE_ID && err instanceof AppError && err.httpStatus === 409
        && err.detail === FIGMA_DISCONNECT_REQUIRED) {
        set({ errorMessage: FIGMA_DISCONNECT_MESSAGE });
        return null;
      }
      set({ errorMessage: toUserMessage(err) });
      return null;
    }
  },

  disconnect: async (connectionId, apiOverride) => {
    const api = resolveApi(apiOverride);
    if (!isValidConnectionId(connectionId)) return false;
    if (!api) {
      set({ errorMessage: categoryMessage("misconfigured") });
      return false;
    }
    const runtimeGeneration = captureRuntimeGeneration();
    try {
      await api.delete(`${BASE_PATH}/${encodeURIComponent(connectionId)}`);
      // Without this the success path filters the NEW account's connection
      // list by the OLD account's connectionId and clears its error banner.
      if (!isCurrentRuntimeGeneration(runtimeGeneration)) return true;
      // The successful delete is authoritative. Invalidate list reads that
      // began before it completed so they cannot reintroduce this account.
      refreshSequence += 1;
      set((state) => ({
        connections: state.connections.filter((conn) => conn.id !== connectionId),
        errorMessage: null,
      }));
      return true;
    } catch (err: unknown) {
      logWarn("disconnect failed", err);
      if (!isCurrentRuntimeGeneration(runtimeGeneration)) return false;
      set({ errorMessage: toUserMessage(err) });
      return false;
    }
  },

  showError: (message) => {
    set({ errorMessage: message });
  },
}));

// Alias for non-React callers (orchestrator wiring, tests): the same store,
// callable as useIntegrations would be and exposing getState/setState.
export const integrationsStore = useIntegrations;
