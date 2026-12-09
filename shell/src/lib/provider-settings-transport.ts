import { randomUUID } from "@matrix-os/ui/random-uuid";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { createBoundProviderSettingsTransport, ProviderSettingsTransportError, readProviderSettingsResponse, validatedSettingsTransport,
  type ValidatedSettingsTransport } from "@matrix-os/ui/provider-settings-transport";
import {
  FUNDED_AI_READINESS_TIMEOUTS,
  TerminalTabIdSchema,
  TerminalWorkspaceIdSchema,
  type ProviderHarnessKind,
  type ProviderSettingsSnapshot,
  type ProviderTerminalSignIn,
} from "@matrix-os/contracts";
import { readProviderSettingsStream, openProviderAgentSetup, canonicalChatProviderCatalogPath, providerSettingsSnapshotPath } from "@matrix-os/ui";
import { terminalRefKey } from "../components/terminal/terminal-session-id";
import { getGatewayUrl } from "./gateway";
import { PROVIDER_SETTINGS_CHANGED_EVENT } from "./canonical-provider-setup";

const REQUEST_TIMEOUT_MS = 10_000;

export { ProviderSettingsTransportError } from "@matrix-os/ui/provider-settings-transport";

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

// The unbound Web transport also streams the progressive snapshot; a computer-bound one reads the plain snapshot.
export type ProviderSettingsTransport = ValidatedSettingsTransport & {
  getProgressiveSnapshot?(signal: AbortSignal, show: (preview: ProviderSettingsSnapshot) => void): Promise<ProviderSettingsSnapshot>;
};

function requestSignal(signal?: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export { boundedProviderSettingsJson } from "@matrix-os/ui/provider-settings-transport";

async function fetchJson(
  fetcher: Fetcher,
  path: string,
  init: RequestInit,
  gatewayUrl = getGatewayUrl(),
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetcher(`${gatewayUrl}${path}`, init);
  } catch (error) {
    console.warn("[provider-settings] Provider settings request failed:", error instanceof Error ? error.name : typeof error);
    throw new ProviderSettingsTransportError("unavailable");
  }
  return readProviderSettingsResponse(response, path);
}

const notifyProviderSettingsChanged = () => {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(PROVIDER_SETTINGS_CHANGED_EVENT));
};

export function createBoundWebProviderSettingsTransport(binding: ComputerBinding): ProviderSettingsTransport {
  return createBoundProviderSettingsTransport(binding, notifyProviderSettingsChanged);
}

export function createProviderSettingsTransport(options: { fetcher?: Fetcher; gatewayUrl?: string } = {}): ProviderSettingsTransport {
  const fetcher = options.fetcher ?? fetch;
  return {
    ...validatedSettingsTransport((path, init) => fetchJson(fetcher, path, init, options.gatewayUrl), notifyProviderSettingsChanged),
    async getProgressiveSnapshot(signal, show) {
      const lifetime = requestSignal(signal, 150_000);
      const url = (options.gatewayUrl ?? getGatewayUrl()) + providerSettingsSnapshotPath();
      const response = await fetcher(url, { cache: "no-store", headers: { Accept: "text/event-stream" }, signal: lifetime });
      return readProviderSettingsStream(response, lifetime, show);
    },
  };
}

export async function openWebProviderTerminalCommand(
  command: string[],
  name: string,
  onOpenTerminal: (sessionId: string) => void,
  isIdentityCurrent: () => boolean,
  signal?: AbortSignal,
  gatewayUrl = getGatewayUrl(),
): Promise<boolean> {
  const isCurrent = () => !signal?.aborted && isIdentityCurrent();
  if (!isCurrent()) return false;
  const ensured = await fetchJson(fetch, "/api/terminal/workspaces/ensure", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}), signal: requestSignal(signal),
  }, gatewayUrl);
  const workspaceId = TerminalWorkspaceIdSchema.safeParse(
    ensured && typeof ensured === "object"
      ? (ensured as { workspace?: { id?: unknown } }).workspace?.id
      : null,
  );
  if (!isCurrent() || !workspaceId.success) return false;
  const created = await fetchJson(
    fetch,
    `/api/terminal/workspaces/${encodeURIComponent(workspaceId.data)}/tabs`,
    {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, cwd: "projects", command }),
      signal: requestSignal(signal),
    },
    gatewayUrl,
  );
  const tabId = TerminalTabIdSchema.safeParse(
    created && typeof created === "object"
      ? (created as { tab?: { id?: unknown } }).tab?.id
      : null,
  );
  if (!isCurrent() || !tabId.success) return false;
  onOpenTerminal(terminalRefKey({ workspaceId: workspaceId.data, tabId: tabId.data }));
  return true;
}

export async function openWebProviderAgentSetup(
  harness: ProviderHarnessKind,
  onOpenTerminal: (sessionId: string) => void,
  runtimeUrl = getGatewayUrl(),
  isCurrent = () => getGatewayUrl() === runtimeUrl,
  terminalSignIn?: ProviderTerminalSignIn,
): Promise<boolean> {
  if (!isCurrent()) return false;
  return openProviderAgentSetup({
    harness,
    terminalSignIn,
    getCatalog: () => fetchJson(fetch, canonicalChatProviderCatalogPath(true, true), {
      signal: requestSignal(undefined, FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs), cache: "no-store",
    }, runtimeUrl),
    openCommand: (cmd) => openWebProviderTerminalCommand(["sh", "-lc", cmd], `setup-${harness}-${randomUUID().slice(0, 8)}`,
      onOpenTerminal, isCurrent, undefined, runtimeUrl),
  });
}
