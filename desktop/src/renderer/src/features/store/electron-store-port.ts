import type { StoreCatalogQuery, StoreConnectFailure, StoreIcon, StoreDraftPatch, StoreInstallStart, StoreRatingSet, StoreSearchQuery } from "@matrix-os/contracts/store";
import { useCreateAppRequest } from "../../stores/create-app-request";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { openChatIndex } from "../mission-control/navigation-roots";
import { activeConnectionIds, hasNewActiveConnection, startConnectPoll } from "@matrix-os/ui";
import { invoke } from "../../lib/operator";
import { useIntegrations } from "../integrations/integrations-store";
import { isStoreErrorCode, storeOrgApprovalBlock } from "@matrix-os/contracts/store";
import { STORE_CLIENT_HEADERS, StoreRequestError, storeDraftCreateBody, type StorePort } from "@matrix-os/ui/store";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { appIconUrl } from "../apps/app-icons";

const REQUEST_TIMEOUT_MS = 10_000;
/** Every write here is a Store request (`/api/store/*`): bounded, and it names the answer shape this client reads. */
const STORE_WRITE = { timeoutMs: REQUEST_TIMEOUT_MS, headers: { ...STORE_CLIENT_HEADERS } };

function toStoreError(error: unknown): never {
  if (error instanceof AppError) {
    // The org refusal's block (which org, listing and release) comes from the body, validated.
    if (isStoreErrorCode(error.detail)) throw new StoreRequestError(error.detail, storeOrgApprovalBlock(error.detail, error.payload?.block));
    if (error.category === "offline" || error.category === "timeout") throw new StoreRequestError("offline");
    if (error.category === "notFound") throw new StoreRequestError("not_found");
    throw new StoreRequestError(error.category === "misconfigured" ? "unavailable" : "unknown");
  }
  throw error;
}

function query(params: StoreCatalogQuery | Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (typeof value === "string") search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : "";
}

/** Electron Desktop transport for the Store, bound to one computer's runtime slot. */
export function createElectronStorePort(api: ApiClient, runtimeSlot: string, platformHost: string, openApp: (path: string, name: string) => void): StorePort {
  let runtime: ApiClient | null = null;
  // Bound on first request, so merely rendering the launcher never touches the runtime client.
  const get = async (path: string, signal: AbortSignal) => {
    runtime ??= api.forRuntime(runtimeSlot);
    // Store requests say which answer shape this client reads; the integration API has no such header.
    return runtime.get<unknown>(path, { cache: "no-store", signal, timeoutMs: REQUEST_TIMEOUT_MS, ...(path.startsWith("/api/store/") ? { headers: { ...STORE_CLIENT_HEADERS } } : {}) }).catch(toStoreError);
  };
  const post = async (path: string, body: unknown) => {
    runtime ??= api.forRuntime(runtimeSlot);
    return runtime.post<unknown>(path, body, STORE_WRITE).catch(toStoreError);
  };
  return {
    installPlan: (listingId, signal) => {
      if (signal.aborted) return Promise.reject(signal.reason);
      return post("/api/store/installs/plan", { listingId });
    },
    installStart: (body: StoreInstallStart) => post("/api/store/installs", body),
    installed: signal => get("/api/store/installed", signal),
    publishApps: signal => get("/api/store/publish/apps", signal),
    draftCreate: (appSlug, options) => post("/api/store/drafts", storeDraftCreateBody(appSlug, options)),
    draftGet: (id, signal) => get(`/api/store/drafts/${encodeURIComponent(id)}`, signal),
    draftPatch: async (id, patch: StoreDraftPatch) => {
      runtime ??= api.forRuntime(runtimeSlot);
      return runtime.patch<unknown>(`/api/store/drafts/${encodeURIComponent(id)}`, patch, STORE_WRITE).catch(toStoreError);
    },
    draftAction: async (id, action) => {
      if (action === "discard") {
        runtime ??= api.forRuntime(runtimeSlot);
        return runtime.delete<unknown>(`/api/store/drafts/${encodeURIComponent(id)}`, { type: "discard" }, STORE_WRITE).catch(toStoreError);
      }
      return post(`/api/store/drafts/${encodeURIComponent(id)}/${action}`, { type: action === "scrub" ? "start" : action.replace("-", "_") });
    },
    publisherListings: signal => get("/api/store/publisher/listings", signal),
    listingAnalytics: (listingId, signal) => get(`/api/store/publisher/listings/${encodeURIComponent(listingId)}/analytics`, signal),
    updates: signal => get("/api/store/updates", signal),
    orgs: signal => get("/api/store/orgs", signal),
    orgStore: (orgId, signal) => get(`/api/store/orgs/${encodeURIComponent(orgId)}`, signal),
    orgAction: (orgId, action) => post(`/api/store/orgs/${encodeURIComponent(orgId)}/actions`, action),
    updateApp: (slug, allowNewAccess, version, newAccess) => post(`/api/store/installed/${encodeURIComponent(slug)}/update`, { type: "update", allowNewAccess, ...(version ? { version } : {}), ...(newAccess ? { newAccess } : {}) }),
    uninstall: async slug => {
      runtime ??= api.forRuntime(runtimeSlot);
      return runtime.delete<unknown>(`/api/store/installed/${encodeURIComponent(slug)}`, { type: "uninstall", data: "keep" }, STORE_WRITE).catch(toStoreError);
    },
    restore: (slug, undo) => post(`/api/store/installed/${encodeURIComponent(slug)}/restore`, { type: "restore", ...undo }),
    reviews: (id, cursor, signal) => get(`/api/store/listings/${encodeURIComponent(id)}/reviews${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, signal),
    setRating: async (id, body: StoreRatingSet) => {
      runtime ??= api.forRuntime(runtimeSlot);
      return runtime.put<unknown>(`/api/store/listings/${encodeURIComponent(id)}/rating`, body, STORE_WRITE).catch(toStoreError);
    },
    installJob: (jobId, signal) => get(`/api/store/installs/${encodeURIComponent(jobId)}`, signal),
    connect: (service, signal) => connectElectron(api, service, signal),
    flags: signal => get("/api/store/flags", signal),
    home: signal => get("/api/store/catalog/home", signal),
    catalog: (params, signal) => get(`/api/store/catalog${query(params)}`, signal),
    search: (params: StoreSearchQuery, signal) => get(`/api/store/search${query({ ...params, worksWith: params.worksWith?.join(",") })}`, signal),
    buildWithMatrix: prompt => {
      // R-BR-9: prefill New app's composer with the gallery build request; the user sends it.
      useCreateAppRequest.setState({ request: { id: Date.now(), prompt } });
      openChatIndex();
    },
    listing: (id, signal) => get(`/api/store/listings/${encodeURIComponent(id)}`, signal),
    connections: signal => get("/api/integrations", signal),
    iconUrl: (icon: StoreIcon) => icon.type === "system" ? appIconUrl(platformHost, icon.slug, runtimeSlot) ?? "" : "",
    openApp,
    // R-ER-4: the Store and Settings → System both act on the connected computer.
    updateSystem: () => {
      useUi.getState().requestSettingsSection("system");
      useTabs.getState().openTab({ kind: "settings", title: "Settings" });
    },
  };
}

const CONNECT_WINDOW_MS = 5 * 60_000;

/** R-IN-3 on Electron: the existing integration connect flow in the system browser, then the sync poll. */
async function connectElectron(api: ApiClient, service: string, signal: AbortSignal): Promise<"connected" | StoreConnectFailure> {
  const integrations = useIntegrations.getState();
  const before = activeConnectionIds(integrations.connections, service);
  const url = await integrations.startConnect(service, api);
  if (signal.aborted) return "cancelled";
  if (!url) return "unavailable";
  try { await invoke("shell:open-external", { url }); }
  catch (error) {
    console.warn("[store] sign-in window unavailable", error instanceof Error ? error.name : "UnknownError");
    return "unavailable";
  }
  return await new Promise(resolve => {
    const deadline = setTimeout(() => { cancel(); resolve("timeout"); }, CONNECT_WINDOW_MS);
    const cancel = startConnectPoll({
      tick: async () => { await useIntegrations.getState().syncNow(api); },
      isDone: () => hasNewActiveConnection(useIntegrations.getState().connections, service, before),
      onSettled: found => { clearTimeout(deadline); resolve(found ? "connected" : "timeout"); },
    });
    signal.addEventListener("abort", () => { clearTimeout(deadline); cancel(); }, { once: true });
  });
}
