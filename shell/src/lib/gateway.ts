import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";

/**
 * Resolve the gateway URL for API calls.
 * Browser: use the current origin, plus the explicit `/vm/<handle>` prefix when
 * the shell runs under an explicit vm route (preview VPSes and multi-machine
 * switching). Root-path `/api` and `/files` calls route through the
 * shell-route cookie to the user's default machine, so an explicit-vm shell
 * that called the bare origin would silently hit the wrong computer; the
 * `/vm/<handle>` prefix makes the target machine explicit on every call.
 * Server: use GATEWAY_URL env var (direct container-internal access).
 */
export function getGatewayUrl(): string {
  if (typeof window !== "undefined") {
    return window.location.origin + getExplicitVmPrefix();
  }
  return process.env.GATEWAY_URL ?? "http://localhost:4000";
}

/**
 * Gateway URL for one request path on the computer this tab shows. `/vm/<handle>`
 * routes carry the runtime in the path; at the root the platform routes only by
 * the `runtime` query, so the tab's `?runtime=<slot>` selection rides on the request.
 */
export function gatewayRequestUrl(path: string): string {
  const url = `${getGatewayUrl()}${path}`;
  const runtimeSlot = rootRuntimeSelection();
  return runtimeSlot ? `${url}${path.includes("?") ? "&" : "?"}runtime=${runtimeSlot}` : url;
}

/** The root `?runtime=<slot>` selection, which the owner socket does not follow; null on `/vm/` paths. */
export function rootRuntimeSelection(): string | null {
  if (typeof window === "undefined" || getExplicitVmPrefix()) return null;
  const runtimeSlot = new URLSearchParams(window.location.search ?? "").get("runtime");
  return runtimeSlot && MatrixComputerRuntimeSlotSchema.safeParse(runtimeSlot).success ? runtimeSlot : null;
}

/**
 * Resolve the gateway WebSocket URL.
 * Browser: current host through the shell proxy, with the same explicit-vm
 * prefix as getGatewayUrl (the platform maps `/vm/<handle>/ws` to the machine's
 * `/ws` upstream).
 * Server: use direct gateway URL.
 */
export function getGatewayWs(): string {
  if (typeof window !== "undefined") {
    const configured = process.env.NEXT_PUBLIC_GATEWAY_WS;
    if (configured && process.env.NEXT_PUBLIC_E2E_AUTHENTICATE_WS === "1") {
      try {
        const explicitUrl = new URL(configured);
        if (["ws:", "wss:"].includes(explicitUrl.protocol)
          && ["127.0.0.1", "localhost", "[::1]"].includes(explicitUrl.hostname.toLowerCase())
          && !explicitUrl.username && !explicitUrl.password) {
          return explicitUrl.toString();
        }
      } catch (error: unknown) {
        if (!(error instanceof TypeError)) throw error;
      }
    }
    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    return `${proto}://${window.location.host}${getExplicitVmPrefix()}/ws`;
  }
  return process.env.NEXT_PUBLIC_GATEWAY_WS ?? "ws://localhost:4000/ws";
}

/**
 * Bind a gateway-owned static asset path to the current explicit computer.
 * The gateway bootstrap intentionally returns portable root-relative paths;
 * browser consumers must add the tab-scoped gateway prefix before rendering
 * them so `/vm/<handle>` tabs never fall back to the primary computer.
 */
export function gatewayAssetUrl(path: string | null | undefined): string | undefined {
  if (!path) return undefined;
  if (typeof window === "undefined" || !path.startsWith("/")) return path;
  return `${getGatewayUrl()}${path}`;
}

/** The `/vm/<handle>` prefix of the current explicit vm route, or "" at the root. */
function getExplicitVmPrefix(): string {
  const pathname = window.location.pathname ?? "";
  const match = pathname.match(/^\/vm\/([A-Za-z0-9_-]{1,64})(?:\/|$)/);
  if (!match) return "";
  const runtimeSlot = new URLSearchParams(window.location.search ?? "").get("runtime");
  return runtimeSlot && /^[A-Za-z0-9_-]{1,32}$/.test(runtimeSlot)
    ? `/vm/${match[1]}/~runtime/${runtimeSlot}`
    : `/vm/${match[1]}`;
}
