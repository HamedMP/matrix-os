import { randomUUID } from "@matrix-os/ui/random-uuid";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import {
  ProviderManagedCreditObservationSchema,
  type ProviderManagedCreditObservation,
  ProviderSettingsMutationResponseSchema,
  ProviderSettingsMutationSchema,
  ProviderSettingsSnapshotSchema,
  FUNDED_AI_READINESS_TIMEOUTS,
  TerminalTabIdSchema,
  TerminalWorkspaceIdSchema,
  type ProviderSettingsMutation,
  type ProviderSettingsMutationResponse,
  type ProviderSettingsSnapshot,
  type ProviderHarnessKind,
} from "@matrix-os/contracts";
import { openProviderAgentSetup, ProviderSettingsTransportError, canonicalChatProviderCatalogPath, providerSettingsSnapshotPath, providerSettingsActionsPath, providerSettingsManagedCreditPath } from "@matrix-os/ui";
import { terminalRefKey } from "../components/terminal/terminal-session-id";
import { getGatewayUrl } from "./gateway";
import { PROVIDER_SETTINGS_CHANGED_EVENT } from "./canonical-provider-setup";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_MUTATION_BYTES = 64 * 1024;

export { ProviderSettingsTransportError } from "@matrix-os/ui";

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ProviderSettingsTransport {
  getManagedCredit(signal?: AbortSignal): Promise<ProviderManagedCreditObservation>;
  getSnapshot(signal?: AbortSignal, options?: { refresh?: boolean }): Promise<ProviderSettingsSnapshot>;
  mutate(mutation: ProviderSettingsMutation, signal?: AbortSignal): Promise<ProviderSettingsMutationResponse>;
}

function requestSignal(signal?: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function boundedProviderSettingsJson(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new ProviderSettingsTransportError("invalid_response");
  }
  if (!response.body) {
    throw new ProviderSettingsTransportError("invalid_response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ProviderSettingsTransportError("invalid_response");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (error) {
    if (error instanceof ProviderSettingsTransportError) throw error;
    throw new ProviderSettingsTransportError("invalid_response");
  }
}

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
  if (!response.ok) {
    if (path === providerSettingsManagedCreditPath) {
      const code = response.status === 404 || response.status === 405 ? "managed_credit_unsupported"
        : response.status === 401 || response.status === 403 ? "managed_credit_unauthorized" : null;
      if (code) {
        try { await response.body?.cancel(); }
        catch (error) { console.warn("[provider-settings] Credit response cleanup failed:", error instanceof Error ? error.name : typeof error); }
        throw new ProviderSettingsTransportError(code);
      }
    }
    let value: unknown;
    try {
      value = await boundedProviderSettingsJson(response);
    } catch (error) {
      console.warn("[provider-settings] Provider settings error response was invalid:", error instanceof Error ? error.name : typeof error);
      throw new ProviderSettingsTransportError("unavailable");
    }
    const code = value && typeof value === "object"
      && "error" in value && value.error && typeof value.error === "object"
      && "code" in value.error && typeof value.error.code === "string"
      ? value.error.code
      : null;
    if (code === "revision_conflict"
      || code === "idempotency_conflict"
      || code === "provider_settings_unavailable") {
      throw new ProviderSettingsTransportError(code);
    }
    throw new ProviderSettingsTransportError("unavailable");
  }
  return await boundedProviderSettingsJson(response, path === providerSettingsManagedCreditPath ? 16 * 1024 : MAX_RESPONSE_BYTES);
}

/** The shared binding supplies the selected destination, session and write guard. */
export function createBoundWebProviderSettingsTransport(binding: ComputerBinding): ProviderSettingsTransport {
  return createProviderSettingsTransport({ gatewayUrl: "", fetcher: (path, init) => {
    if (typeof path !== "string" || (init?.method !== undefined && init.method !== "POST")) {
      throw new ProviderSettingsTransportError("invalid_request");
    }
    return binding.request(path, { method: init?.method === "POST" ? "POST" : "GET",
      signal: init?.signal ?? undefined, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
  } });
}

export function createProviderSettingsTransport(
  options: { fetcher?: Fetcher; gatewayUrl?: string } = {},
): ProviderSettingsTransport {
  const read = (path: string, init: RequestInit) => fetchJson(options.fetcher ?? fetch, path, init, options.gatewayUrl);
  return {
    async getManagedCredit(signal) {
      const value = await read(providerSettingsManagedCreditPath, {
        cache: "no-store", headers: { Accept: "application/json" }, signal: requestSignal(signal),
      });
      const parsed = ProviderManagedCreditObservationSchema.safeParse(value);
      if (!parsed.success) throw new ProviderSettingsTransportError("invalid_response");
      return parsed.data;
    },
    async getSnapshot(signal, options = {}) {
      const value = await read(providerSettingsSnapshotPath(options.refresh), {
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: requestSignal(signal, FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs),
      });
      const parsed = ProviderSettingsSnapshotSchema.safeParse(value);
      if (!parsed.success) throw new ProviderSettingsTransportError("invalid_response");
      return parsed.data;
    },
    async mutate(input, signal) {
      const mutation = ProviderSettingsMutationSchema.safeParse(input);
      if (!mutation.success) throw new ProviderSettingsTransportError("invalid_request");
      const body = JSON.stringify(mutation.data);
      if (new TextEncoder().encode(body).byteLength > MAX_MUTATION_BYTES) {
        throw new ProviderSettingsTransportError("invalid_request");
      }
      const value = await read(providerSettingsActionsPath, {
        method: "POST",
        cache: "no-store",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body,
        signal: requestSignal(signal),
      });
      const parsed = ProviderSettingsMutationResponseSchema.safeParse(value);
      if (!parsed.success) throw new ProviderSettingsTransportError("invalid_response");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event(PROVIDER_SETTINGS_CHANGED_EVENT));
      }
      return parsed.data;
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
): Promise<boolean> {
  if (!isCurrent()) return false;
  return openProviderAgentSetup({
    harness,
    getCatalog: () => fetchJson(fetch, canonicalChatProviderCatalogPath(true, true), {
      signal: requestSignal(undefined, FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs), cache: "no-store",
    }, runtimeUrl),
    openCommand: (cmd) => openWebProviderTerminalCommand(["sh", "-lc", cmd], `setup-${harness}-${randomUUID().slice(0, 8)}`,
      onOpenTerminal, isCurrent, undefined, runtimeUrl),
  });
}
