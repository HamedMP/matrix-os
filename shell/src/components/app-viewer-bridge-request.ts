import { isVerifiedStarterProvenance, starterProvenancePath, type AppBridgeProvenance } from "@matrix-os/contracts/app-gallery-bridge-policy";
import { prepareAppBridgeFetch } from "./app-capability-request";
import { bridgeFetchStarterIdentity, isAllowedBridgeFetchUrl } from "./app-viewer-bridge-policy";

const STARTER_PROVENANCE_TIMEOUT_MS = 5_000;
const MAX_STARTER_PROVENANCE_BYTES = 256;

/** Connections belong to the signed-in owner on the platform, not to a VPS. */
export function resolveBridgeFetchUrl(gatewayUrl: string, url: string): string {
  return url === "/api/integrations"
    ? new URL(url, gatewayUrl).toString()
    : `${gatewayUrl}${url}`;
}

function bridgeFetchMethod(payload: unknown): { url: unknown; source: RequestInit; method: string } {
  if (!payload || typeof payload !== "object") throw new Error("Invalid bridge fetch payload");
  const { url, init } = payload as { url?: unknown; init?: unknown };
  const source = init && typeof init === "object" ? init as RequestInit : {};
  if (source.method !== undefined && typeof source.method !== "string") throw new Error("Invalid bridge fetch method");
  return { url, source, method: (source.method ?? "GET").toUpperCase() };
}

/** Authorize the same method that the trusted parent will dispatch. */
export function prepareBridgeFetchRequest(appName: string, payload: unknown, provenance: AppBridgeProvenance = {}): { url: string; init: RequestInit } {
  const { url, source, method } = bridgeFetchMethod(payload);
  if (typeof url !== "string" || !isAllowedBridgeFetchUrl(appName, url, method, provenance)) throw new Error("Blocked bridge fetch URL");
  const requestInit = { ...source, method };
  return prepareAppBridgeFetch(appName, url, requestInit);
}

/**
 * Asks the selected computer's gateway whether apps/<id> is the starter its gallery installed.
 * Any failure, and any answer but the exact `{ starter: true }`, is "not verified".
 */
async function readStarterProvenance(
  id: string,
  options: { gatewayUrl: string; signal: AbortSignal; fetchFn?: typeof fetch },
): Promise<boolean> {
  try {
    const response = await (options.fetchFn ?? fetch)(`${options.gatewayUrl}${starterProvenancePath(id)}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(STARTER_PROVENANCE_TIMEOUT_MS)]),
    });
    if (!response.ok) return false;
    const text = await response.text();
    if (text.length > MAX_STARTER_PROVENANCE_BYTES) return false;
    return isVerifiedStarterProvenance(JSON.parse(text));
  } catch (error: unknown) {
    console.warn("[app-viewer] starter provenance unavailable", error instanceof Error ? error.name : "UnknownError");
    return false;
  }
}

/**
 * prepareBridgeFetchRequest for the app bridge: a starter's request for the owner inventory is
 * allowed only after the gateway confirmed the folder is the bundled starter, so another app that
 * took the starter's slug gets nothing.
 */
export async function authorizeBridgeFetchRequest(
  appName: string,
  payload: unknown,
  options: { gatewayUrl: string; signal: AbortSignal; fetchFn?: typeof fetch },
): Promise<{ url: string; init: RequestInit }> {
  const { url, method } = bridgeFetchMethod(payload);
  const starter = typeof url === "string" ? bridgeFetchStarterIdentity(appName, url, method) : null;
  const provenance = starter ? { verifiedStarter: await readStarterProvenance(starter, options) } : {};
  return prepareBridgeFetchRequest(appName, payload, provenance);
}
