import { describe, expect, it, vi } from "vitest";
import { STORE_CLIENT_SHAPE_HEADER } from "@matrix-os/contracts/store";
import { installGatewayCors } from "@desktop/main/auth/header-injection";
import { createElectronStorePort } from "@desktop/renderer/src/features/store/electron-store-port";
import type { ApiClient } from "@desktop/renderer/src/lib/api";

// ENG-764 Codex r11 P1-1. Outcome: the Store opens in Electron Desktop. Fault: the Store transport
// sends `x-matrix-store-client-shape` on every request, reads included, which makes each one a
// preflighted request; Electron answers the preflight with its own allowlist, which did not name
// the header, so Chromium blocked every Store request before it reached the gateway.
const GATEWAY = "https://app.matrix-os.com";

type Listener = (
  details: { url: string; method: string; responseHeaders?: Record<string, string[]>; resourceType?: string },
  callback: (response: { responseHeaders?: Record<string, string[]>; statusLine?: string }) => void,
) => void;

/** The headers Electron's preflight answer allows for a gateway request, lower-cased. */
function allowedHeaders(url: string): string[] {
  let listener: Listener | null = null;
  installGatewayCors({ webRequest: { onBeforeSendHeaders: () => undefined, onHeadersReceived: (l: Listener) => { listener = l; } } }, () => GATEWAY, "null");
  const answered = vi.fn();
  listener!({ url, method: "OPTIONS" }, answered);
  const value: string = answered.mock.calls[0]?.[0]?.responseHeaders?.["Access-Control-Allow-Headers"]?.[0] ?? "";
  return value.toLowerCase().split(/,\s*/);
}

/** Every header name the Electron Store transport puts on its requests, lower-cased. */
async function storeRequestHeaders(): Promise<string[]> {
  const names = new Set<string>();
  const record = (options?: { headers?: Record<string, string> }) => { for (const name of Object.keys(options?.headers ?? {})) names.add(name.toLowerCase()); return Promise.resolve({}); };
  const runtime = {
    get: (_path: string, options?: { headers?: Record<string, string> }) => record(options),
    post: (_path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(options),
    put: (_path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(options),
    patch: (_path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(options),
    delete: (_path: string, _body: unknown, options?: { headers?: Record<string, string> }) => record(options),
  };
  const port = createElectronStorePort({ forRuntime: () => runtime } as unknown as ApiClient, "primary", "app.matrix-os.com", () => undefined);
  const signal = new AbortController().signal;
  await Promise.all([
    port.home(signal), port.installed(signal), port.installPlan("aaaaaaaaaaaa:garden-planner", signal),
    port.updateApp("garden-planner", false), port.uninstall("garden-planner"), port.draftPatch("d1", {} as never),
  ]);
  return [...names];
}

describe("Electron Desktop: the Store's requests pass the gateway preflight", () => {
  it("allows every header the Store transport sends, by name", async () => {
    const sent = await storeRequestHeaders();
    expect(sent).toContain(STORE_CLIENT_SHAPE_HEADER);

    const allowed = allowedHeaders(`${GATEWAY}/api/store/home`);
    expect(sent.filter(name => !allowed.includes(name))).toEqual([]);
    // Named headers only: a wildcard would let the renderer send the gateway anything.
    expect(allowed).not.toContain("*");
    expect(allowed.filter(name => name === STORE_CLIENT_SHAPE_HEADER)).toHaveLength(1);
  });
});
