import type { StoreCatalogQuery, StoreConnectFailure, StoreDraftPatch, StoreIcon, StoreInstallStart, StoreRatingSet, StoreSearchQuery } from "@matrix-os/contracts/store";
import { activeConnectionIds, hasNewActiveConnection, startConnectPoll, type ConnectPollConnection } from "@matrix-os/ui";
import { STORE_CLIENT_HEADERS, storeDraftCreateBody, storeRequestErrorFromBody, StoreRequestError, type StorePort } from "@matrix-os/ui/store";
import { gatewayAssetUrl, getGatewayUrl } from "@/lib/gateway";
import { requestSettings } from "@/lib/settings-requests";

const REQUEST_TIMEOUT_MS = 10_000;

type JsonGet = (path: string, signal: AbortSignal, init?: RequestInit) => Promise<unknown>;

async function requestJson(base: string, path: string, signal: AbortSignal, init: RequestInit = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      cache: "no-store",
      ...init,
      // Store requests say which answer shape this client reads; the integration API has no such header.
      headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(path.startsWith("/api/store/") ? STORE_CLIENT_HEADERS : {}) },
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new StoreRequestError(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "unavailable");
  }
  let body: unknown = null;
  try { body = await response.json(); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  if (!response.ok) throw storeRequestErrorFromBody(response.status, body);
  return body;
}

function query(params: StoreCatalogQuery | Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (typeof value === "string") search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : "";
}

export interface WebStorePortOptions {
  /** Another computer's gateway (Web Mobile's selected home computer), as an http(s) URL; default: this page's gateway. */
  baseUrl?: string;
  /**
   * R-ER-4: the host's system update for this port's computer. Web Desktop and Web Canvas pass
   * `openWebSystemUpdate`; a host with no such entry point (Web Mobile) leaves it out.
   */
  updateSystem?: () => void;
}

/** Web Desktop / Web Canvas: Settings → System of this page's computer, where its update is installed. */
export function openWebSystemUpdate(): void {
  if (!requestSettings("system")) console.warn("[store] system update unavailable: no shell owns Settings");
}

/** Web Desktop / Web Canvas / Web Mobile transport for the Store, on the current (or the given) computer's gateway. */
export function createWebStorePort(openApp: (path: string, name: string) => void, buildWithMatrix: (prompt: string) => void = () => undefined, options: WebStorePortOptions = {}): StorePort {
  const base = options.baseUrl?.replace(/\/+$/, "");
  const getJson: JsonGet = (path, signal, init) => requestJson(base ?? getGatewayUrl(), path, signal, init);
  return {
    flags: signal => getJson("/api/store/flags", signal),
    home: signal => getJson("/api/store/catalog/home", signal),
    catalog: (params, signal) => getJson(`/api/store/catalog${query(params)}`, signal),
    search: (params: StoreSearchQuery, signal) => getJson(`/api/store/search${query({ ...params, worksWith: params.worksWith?.join(",") })}`, signal),
    buildWithMatrix,
    installed: signal => getJson("/api/store/installed", signal),
    publishApps: signal => getJson("/api/store/publish/apps", signal),
    draftCreate: (appSlug, options) => getJson("/api/store/drafts", new AbortController().signal, { method: "POST", body: JSON.stringify(storeDraftCreateBody(appSlug, options)) }),
    draftGet: (id, signal) => getJson(`/api/store/drafts/${encodeURIComponent(id)}`, signal),
    draftPatch: (id, patch: StoreDraftPatch) => getJson(`/api/store/drafts/${encodeURIComponent(id)}`, new AbortController().signal, { method: "PATCH", body: JSON.stringify(patch) }),
    draftAction: (id, action) => action === "discard"
      ? getJson(`/api/store/drafts/${encodeURIComponent(id)}`, new AbortController().signal, { method: "DELETE", body: JSON.stringify({ type: "discard" }) })
      : getJson(`/api/store/drafts/${encodeURIComponent(id)}/${action}`, new AbortController().signal, { method: "POST", body: JSON.stringify({ type: action === "scrub" ? "start" : action.replace("-", "_") }) }),
    publisherListings: signal => getJson("/api/store/publisher/listings", signal),
    listingAnalytics: (listingId, signal) => getJson(`/api/store/publisher/listings/${encodeURIComponent(listingId)}/analytics`, signal),
    updates: signal => getJson("/api/store/updates", signal),
    orgs: signal => getJson("/api/store/orgs", signal),
    orgStore: (orgId, signal) => getJson(`/api/store/orgs/${encodeURIComponent(orgId)}`, signal),
    orgAction: (orgId, action) => getJson(`/api/store/orgs/${encodeURIComponent(orgId)}/actions`, new AbortController().signal, { method: "POST", body: JSON.stringify(action) }),
    updateApp: (slug, allowNewAccess, version, newAccess) => getJson(`/api/store/installed/${encodeURIComponent(slug)}/update`, new AbortController().signal, { method: "POST", body: JSON.stringify({ type: "update", allowNewAccess, ...(version ? { version } : {}), ...(newAccess ? { newAccess } : {}) }) }),
    uninstall: slug => getJson(`/api/store/installed/${encodeURIComponent(slug)}`, new AbortController().signal, { method: "DELETE", body: JSON.stringify({ type: "uninstall", data: "keep" }) }),
    restore: (slug, undo) => getJson(`/api/store/installed/${encodeURIComponent(slug)}/restore`, new AbortController().signal, { method: "POST", body: JSON.stringify({ type: "restore", ...undo }) }),
    reviews: (id, cursor, signal) => getJson(`/api/store/listings/${encodeURIComponent(id)}/reviews${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, signal),
    setRating: (id, body: StoreRatingSet) => getJson(`/api/store/listings/${encodeURIComponent(id)}/rating`, new AbortController().signal, { method: "PUT", body: JSON.stringify(body) }),
    listing: (id, signal) => getJson(`/api/store/listings/${encodeURIComponent(id)}`, signal),
    connections: signal => getJson("/api/integrations", signal),
    installPlan: (listingId, signal) => getJson("/api/store/installs/plan", signal, { method: "POST", body: JSON.stringify({ listingId }) }),
    installStart: (body: StoreInstallStart) => getJson("/api/store/installs", new AbortController().signal, { method: "POST", body: JSON.stringify(body) }),
    installJob: (jobId, signal) => getJson(`/api/store/installs/${encodeURIComponent(jobId)}`, signal),
    connect: (service, signal) => connectWeb(getJson, service, signal),
    iconUrl: (icon: StoreIcon) => {
      if (icon.type !== "system") return "";
      const path = `/icons/${encodeURIComponent(icon.slug)}.png`;
      return base ? `${base}${path}` : gatewayAssetUrl(path) ?? "";
    },
    openApp,
    ...(options.updateSystem ? { updateSystem: options.updateSystem } : {}),
  };
}

const CONNECT_WINDOW_MS = 5 * 60_000;
const CONNECT_POLL_INTERVALS_MS = Array.from({ length: 150 }, () => 2_000);

function connections(value: unknown): ConnectPollConnection[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
    && typeof (item as { service?: unknown }).service === "string" && typeof (item as { status?: unknown }).status === "string"
    ? [{ id: (item as { id: string }).id, service: (item as { service: string }).service, status: (item as { status: string }).status }] : []);
}

/** R-IN-3 on Web: a popup on the existing connect flow, then a 2 s readiness poll for at most 5 minutes. */
async function connectWeb(getJson: JsonGet, service: string, signal: AbortSignal): Promise<"connected" | StoreConnectFailure> {
  const popup = window.open("about:blank", "_blank", "width=600,height=720");
  if (!popup) return "cancelled";
  try {
    const before = activeConnectionIds(connections(await getJson("/api/integrations", signal)), service);
    const started = await getJson("/api/integrations/connect", signal, { method: "POST", body: JSON.stringify({ service }) });
    const url = started && typeof started === "object" && typeof (started as { url?: unknown }).url === "string" ? new URL((started as { url: string }).url) : null;
    if (!url || url.protocol !== "https:") { popup.close(); return "unavailable"; }
    popup.opener = null;
    popup.location.href = url.href;
    let latest: ConnectPollConnection[] = [];
    return await new Promise(resolve => {
      const deadline = setTimeout(() => { cancel(); resolve("timeout"); }, CONNECT_WINDOW_MS);
      const cancel = startConnectPoll({
        intervals: CONNECT_POLL_INTERVALS_MS,
        tick: async () => {
          try { await getJson("/api/integrations/sync", signal, { method: "POST", body: "{}" }); }
          catch (error) { console.warn("[store] integration sync failed", error instanceof Error ? error.name : "UnknownError"); }
          latest = connections(await getJson("/api/integrations", signal));
        },
        isDone: () => hasNewActiveConnection(latest, service, before),
        onSettled: found => { clearTimeout(deadline); resolve(found ? "connected" : popup.closed ? "cancelled" : "timeout"); },
      });
      signal.addEventListener("abort", () => { clearTimeout(deadline); cancel(); }, { once: true });
    });
  } catch (error) {
    popup.close();
    if (signal.aborted) throw error;
    console.warn("[store] integration connect failed", error instanceof Error ? error.name : "UnknownError");
    return "unavailable";
  }
}
