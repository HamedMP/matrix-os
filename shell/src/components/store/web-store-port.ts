import type { StoreCatalogQuery, StoreConnectFailure, StoreDraftPatch, StoreIcon, StoreInstallStart, StoreRatingSet, StoreSearchQuery } from "@matrix-os/contracts/store";
import { activeConnectionIds, hasNewActiveConnection, startConnectPoll, type ConnectPollConnection } from "@matrix-os/ui";
import { storeRequestErrorFromBody, StoreRequestError, type StorePort } from "@matrix-os/ui/store";
import { gatewayAssetUrl, getGatewayUrl } from "@/lib/gateway";

const REQUEST_TIMEOUT_MS = 10_000;

async function getJson(path: string, signal: AbortSignal, init: RequestInit = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${getGatewayUrl()}${path}`, {
      cache: "no-store",
      ...init,
      headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}) },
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

/** Web Desktop / Web Canvas transport for the Store, on the current computer's gateway. */
export function createWebStorePort(openApp: (path: string, name: string) => void, buildWithMatrix: (prompt: string) => void = () => undefined): StorePort {
  return {
    flags: signal => getJson("/api/store/flags", signal),
    home: signal => getJson("/api/store/catalog/home", signal),
    catalog: (params, signal) => getJson(`/api/store/catalog${query(params)}`, signal),
    search: (params: StoreSearchQuery, signal) => getJson(`/api/store/search${query({ ...params, worksWith: params.worksWith?.join(",") })}`, signal),
    buildWithMatrix,
    installed: signal => getJson("/api/store/installed", signal),
    publishApps: signal => getJson("/api/store/publish/apps", signal),
    draftCreate: appSlug => getJson("/api/store/drafts", new AbortController().signal, { method: "POST", body: JSON.stringify({ type: "create", appSlug }) }),
    draftGet: (id, signal) => getJson(`/api/store/drafts/${encodeURIComponent(id)}`, signal),
    draftPatch: (id, patch: StoreDraftPatch) => getJson(`/api/store/drafts/${encodeURIComponent(id)}`, new AbortController().signal, { method: "PATCH", body: JSON.stringify(patch) }),
    draftAction: (id, action) => action === "discard"
      ? getJson(`/api/store/drafts/${encodeURIComponent(id)}`, new AbortController().signal, { method: "DELETE", body: JSON.stringify({ type: "discard" }) })
      : getJson(`/api/store/drafts/${encodeURIComponent(id)}/${action}`, new AbortController().signal, { method: "POST", body: JSON.stringify({ type: action === "scrub" ? "start" : action.replace("-", "_") }) }),
    publisherListings: signal => getJson("/api/store/publisher/listings", signal),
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
    connect: connectWeb,
    iconUrl: (icon: StoreIcon) => icon.type === "system" ? gatewayAssetUrl(`/icons/${encodeURIComponent(icon.slug)}.png`) ?? "" : "",
    openApp,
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
async function connectWeb(service: string, signal: AbortSignal): Promise<"connected" | StoreConnectFailure> {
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
