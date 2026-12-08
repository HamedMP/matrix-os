import type { StoreCatalogQuery, StoreIcon } from "@matrix-os/contracts/store";
import { isStoreErrorCode } from "@matrix-os/contracts/store";
import { StoreRequestError, type StorePort } from "@matrix-os/ui/store";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { appIconUrl } from "../apps/app-icons";

const REQUEST_TIMEOUT_MS = 10_000;

function toStoreError(error: unknown): never {
  if (error instanceof AppError) {
    if (isStoreErrorCode(error.detail)) throw new StoreRequestError(error.detail);
    if (error.category === "offline" || error.category === "timeout") throw new StoreRequestError("offline");
    if (error.category === "notFound") throw new StoreRequestError("not_found");
    throw new StoreRequestError(error.category === "misconfigured" ? "unavailable" : "unknown");
  }
  throw error;
}

function query(params: StoreCatalogQuery): string {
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
    return runtime.get<unknown>(path, { cache: "no-store", signal, timeoutMs: REQUEST_TIMEOUT_MS }).catch(toStoreError);
  };
  return {
    flags: signal => get("/api/store/flags", signal),
    home: signal => get("/api/store/catalog/home", signal),
    catalog: (params, signal) => get(`/api/store/catalog${query(params)}`, signal),
    listing: (id, signal) => get(`/api/store/listings/${encodeURIComponent(id)}`, signal),
    connections: signal => get("/api/integrations", signal),
    iconUrl: (icon: StoreIcon) => icon.type === "system" ? appIconUrl(platformHost, icon.slug, runtimeSlot) ?? "" : "",
    openApp,
  };
}
