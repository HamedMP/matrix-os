import { FUNDED_AI_READINESS_TIMEOUTS, ProviderManagedCreditObservationSchema, ProviderSettingsMutationResponseSchema,
  ProviderSettingsMutationSchema, ProviderSettingsSnapshotSchema, type ProviderManagedCreditObservation,
  type ProviderSettingsMutation, type ProviderSettingsMutationResponse, type ProviderSettingsSnapshot,
  ProviderDiscoveredHarnessIdSchema, ProviderHarnessPathInputSchema } from "@matrix-os/contracts";
import { z } from "zod/v4";

type ProviderHarnessPathInput = z.infer<typeof ProviderHarnessPathInputSchema>;
import type { ComputerBinding } from "../computers/computer-binding.js";
import { managedCreditReadPath, providerSettingsSnapshotPath, providerSettingsManagedCreditPath, providerSettingsActionsPath } from "../provider-projection-paths.js";
import { ProviderSettingsTransportError, type ProviderSettingsTransport } from "./provider-settings-controller.js";
export { ProviderSettingsTransportError } from "./provider-settings-controller.js";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_MUTATION_BYTES = 64 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;

export interface ValidatedSettingsTransport {
  getManagedCredit(signal?: AbortSignal, includeDailyCreditSpend?: boolean): Promise<ProviderManagedCreditObservation>;
  getSnapshot(signal?: AbortSignal, options?: { refresh?: boolean; harnessDiscovery?: boolean }): Promise<ProviderSettingsSnapshot>;
  mutate(mutation: ProviderSettingsMutation, signal?: AbortSignal): Promise<ProviderSettingsMutationResponse>;
  /** WS-15 93.7: owner path override for a discovered harness (null clears it). */
  setHarnessPath?(id: string, input: ProviderHarnessPathInput, signal?: AbortSignal): Promise<{ revision: number }>;
}

const HarnessPathResultSchema = z.object({ revision: z.number().int().nonnegative() });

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
  } finally {
    reader.releaseLock();
  }
}

export async function readProviderSettingsResponse(response: Response, path: string): Promise<unknown> {
  if (!response.ok) {
    if (path.split("?", 1)[0] === providerSettingsManagedCreditPath) {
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
  return await boundedProviderSettingsJson(response, path.split("?", 1)[0] === providerSettingsManagedCreditPath ? 16 * 1024 : MAX_RESPONSE_BYTES);
}

export function validatedSettingsTransport(read: (path: string, init: RequestInit) => Promise<unknown>, onMutation?: () => void): ValidatedSettingsTransport {
  return {
    async getManagedCredit(signal, includeDailyCreditSpend = false) {
      const value = await read(managedCreditReadPath(includeDailyCreditSpend), {
        cache: "no-store", headers: { Accept: "application/json" }, signal: requestSignal(signal),
      });
      const parsed = ProviderManagedCreditObservationSchema.safeParse(value);
      if (!parsed.success) throw new ProviderSettingsTransportError("invalid_response");
      return parsed.data;
    },
    async getSnapshot(signal, options = {}) {
      const value = await read(providerSettingsSnapshotPath(options.refresh, options.harnessDiscovery), {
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
      onMutation?.();
      return parsed.data;
    },
    async setHarnessPath(id, input, signal) {
      const harness = ProviderDiscoveredHarnessIdSchema.safeParse(id);
      const body = ProviderHarnessPathInputSchema.safeParse(input);
      if (!harness.success || !body.success) throw new ProviderSettingsTransportError("invalid_request");
      const value = await read(`/api/ai/provider-settings/harnesses/${encodeURIComponent(harness.data)}/path`, {
        method: "PUT", cache: "no-store", headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body.data), signal: requestSignal(signal),
      });
      const parsed = HarnessPathResultSchema.safeParse(value);
      if (!parsed.success) throw new ProviderSettingsTransportError("invalid_response");
      onMutation?.();
      return parsed.data;
    },
  };
}

/**
 * Adds harness discovery to snapshot reads while All harnesses is open (93.7). The caller supplies the current
 * choice when the request starts so ordinary Settings visits never probe the computer's CLIs.
 */
export function withHarnessDiscovery<T extends Pick<ProviderSettingsTransport, "getSnapshot">>(transport: T, shouldDiscover: () => boolean): T {
  return { ...transport, getSnapshot: (signal, options = {}) => transport.getSnapshot(signal, { ...options, harnessDiscovery: shouldDiscover() }) };
}

/** Tracks the catalog view for a mounted adapter, even when its transport is replaced. */
export function createHarnessDiscoveryState() {
  let open = false;
  return {
    isOpen: () => open,
    setOpen(next: boolean) { open = next; },
  };
}

export function createBoundProviderSettingsTransport(binding: ComputerBinding, onMutation?: () => void): ValidatedSettingsTransport {
  return validatedSettingsTransport(async (path, init) => {
    try {
      const response = await binding.request(path, { method: init.method === "POST" || init.method === "PUT" ? init.method : "GET",
        timeoutMs: path.startsWith("/api/ai/provider-settings?") ? FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs : REQUEST_TIMEOUT_MS,
        signal: init.signal ?? undefined, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      const result = await readProviderSettingsResponse(response, path);
      binding.signal.throwIfAborted();
      init.signal?.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof ProviderSettingsTransportError) throw error;
      throw new ProviderSettingsTransportError("unavailable");
    }
  }, onMutation);
}
