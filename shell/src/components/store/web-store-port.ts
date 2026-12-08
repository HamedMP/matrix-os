import type { StoreCatalogQuery, StoreIcon } from "@matrix-os/contracts/store";
import { storeRequestErrorFromBody, StoreRequestError, type StorePort } from "@matrix-os/ui/store";
import { gatewayAssetUrl, getGatewayUrl } from "@/lib/gateway";

const REQUEST_TIMEOUT_MS = 10_000;

async function getJson(path: string, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${getGatewayUrl()}${path}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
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

function query(params: StoreCatalogQuery): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (typeof value === "string") search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : "";
}

/** Web Desktop / Web Canvas transport for the Store, on the current computer's gateway. */
export function createWebStorePort(openApp: (path: string, name: string) => void): StorePort {
  return {
    flags: signal => getJson("/api/store/flags", signal),
    home: signal => getJson("/api/store/catalog/home", signal),
    catalog: (params, signal) => getJson(`/api/store/catalog${query(params)}`, signal),
    listing: (id, signal) => getJson(`/api/store/listings/${encodeURIComponent(id)}`, signal),
    connections: signal => getJson("/api/integrations", signal),
    iconUrl: (icon: StoreIcon) => icon.type === "system" ? gatewayAssetUrl(`/icons/${encodeURIComponent(icon.slug)}.png`) ?? "" : "",
    openApp,
  };
}
