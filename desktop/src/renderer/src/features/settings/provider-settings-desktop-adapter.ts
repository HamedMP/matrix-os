import {
  ProviderManagedCreditObservationSchema,
  ProviderConnectionAttemptActionSchema,
  ProviderSettingsMutationResponseSchema,
  ProviderSettingsMutationSchema,
  ProviderSettingsSnapshotSchema,
  TerminalTabIdSchema,
  TerminalWorkspaceIdSchema,
  FUNDED_AI_READINESS_TIMEOUTS,
  FUNDED_AI_CHECKOUT_TIMEOUT_MS,
  FreeAiCreditUnavailableError,
  MATRIX_FREE_AI_CREDIT_UNAVAILABLE,
  type ProviderSettingsMutation,
  type ProviderSettingsMutationResponse,
  type ProviderSettingsSnapshot,
  type ProviderHarnessKind,
  type ProviderTerminalSignIn,
} from "@matrix-os/contracts";
import { readProviderSettingsStream, githubDeveloperDisconnectCommand, openProviderAgentSetup, canonicalChatProviderCatalogPath, providerSettingsSnapshotPath, providerSettingsActionsPath, managedCreditReadPath } from "@matrix-os/ui";
import type {
  ProviderSettingsTransport,
  ProviderSettingsTransportErrorCode,
} from "@matrix-os/ui";
import { AppError } from "../../../../shared/app-error";
import { buildGatewayUrl, type ApiClient } from "../../lib/api";
import { invoke } from "../../lib/operator";
import { terminalRefKey } from "../../lib/terminal-workspaces";
import { isValidShellSessionName, readShellSessions, useShellSessions, type ShellSessionSummary } from "../../stores/shell-sessions";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { openTerminalSession } from "../mission-control/navigation-roots";

const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_MUTATION_BYTES = 64 * 1024;
const MAX_CHECKOUT_RESPONSE_BYTES = 8 * 1024;
const PROVIDER_TERMINAL_DISCOVERY_ATTEMPTS = 8;
const PROVIDER_TERMINAL_DISCOVERY_INTERVAL_MS = 250;
const PROVIDER_AUTH_SESSION_PATTERN = /^provider-auth-[0-9a-z]{50}$/;
let latestTerminalHandoff: symbol | undefined;

export { desktopProviderIdentityKey } from "../../lib/provider-settings-identity";

class DesktopProviderSettingsTransportError extends Error {
  constructor(readonly code: ProviderSettingsTransportErrorCode) {
    super("Provider settings are unavailable.");
    this.name = "DesktopProviderSettingsTransportError";
  }
}

function mapTransportError(error: unknown): DesktopProviderSettingsTransportError {
  if (error instanceof DesktopProviderSettingsTransportError) return error;
  if (error instanceof AppError) {
    if (error.detail === "revision_conflict"
      || error.detail === "idempotency_conflict"
      || error.detail === "provider_settings_unavailable") {
      return new DesktopProviderSettingsTransportError(error.detail);
    }
  }
  return new DesktopProviderSettingsTransportError("unavailable");
}

export function createDesktopProviderSettingsTransport(api: ApiClient): Omit<ProviderSettingsTransport, "getSnapshot" | "mutate"> & {
  getSnapshot(signal: AbortSignal, options?: Parameters<ProviderSettingsTransport["getSnapshot"]>[1]): Promise<ProviderSettingsSnapshot>;
  mutate(mutation: ProviderSettingsMutation, signal: AbortSignal): Promise<ProviderSettingsMutationResponse>;
} {
  return {
    ...(typeof api.openStream === "function" && {
      async getProgressiveSnapshot(signal: AbortSignal, show: (preview: ProviderSettingsSnapshot) => void) {
        const lifetime = AbortSignal.any([signal, AbortSignal.timeout(150_000)]);
        const response = await api.openStream(providerSettingsSnapshotPath(), {
          accept: "text/event-stream", timeoutMs: 150_000, signal: lifetime,
        });
        return readProviderSettingsStream(response, lifetime, show);
      },
    }),
    async getManagedCredit(signal, includeDailyCreditSpend = false) {
      try {
        const value = await api.get<unknown>(managedCreditReadPath(includeDailyCreditSpend), {
          maxBytes: 16 * 1024, signal, timeoutMs: 10_000, cache: "no-store", omitErrorBody: true,
        });
        const parsed = ProviderManagedCreditObservationSchema.safeParse(value);
        if (!parsed.success) throw new DesktopProviderSettingsTransportError("invalid_response");
        return parsed.data;
      } catch (error) {
        if (error instanceof AppError) {
          if (error.httpStatus === 404 || error.httpStatus === 405 || error.category === "notFound") throw new DesktopProviderSettingsTransportError("managed_credit_unsupported");
          if (error.category === "unauthorized") throw new DesktopProviderSettingsTransportError("managed_credit_unauthorized");
        }
        throw mapTransportError(error);
      }
    },
    async getSnapshot(signal, options = {}) {
      try {
        const value = await api.get<unknown>(providerSettingsSnapshotPath(options.refresh, options.harnessDiscovery), {
          maxBytes: MAX_RESPONSE_BYTES, headers: { Accept: "application/json" },
          signal,
          timeoutMs: FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs,
        });
        const parsed = ProviderSettingsSnapshotSchema.safeParse(value);
        if (!parsed.success) throw new DesktopProviderSettingsTransportError("invalid_response");
        return parsed.data;
      } catch (error) {
        throw mapTransportError(error);
      }
    },
    async mutate(input, signal) {
      const mutation = ProviderSettingsMutationSchema.safeParse(input);
      if (!mutation.success) throw new DesktopProviderSettingsTransportError("invalid_request");
      const encoded = new TextEncoder().encode(JSON.stringify(mutation.data));
      if (encoded.byteLength > MAX_MUTATION_BYTES) {
        throw new DesktopProviderSettingsTransportError("invalid_request");
      }
      try {
        const value = await api.post<unknown>(providerSettingsActionsPath, mutation.data, {
          maxBytes: MAX_RESPONSE_BYTES,
          signal,
        });
        const parsed = ProviderSettingsMutationResponseSchema.safeParse(value);
        if (!parsed.success) throw new DesktopProviderSettingsTransportError("invalid_response");
        return parsed.data;
      } catch (error) {
        throw mapTransportError(error);
      }
    },
  };
}

export async function openExistingProviderTerminalSession(
  api: ApiClient,
  terminalSessionId: string,
  isIdentityCurrent: () => boolean = () => true,
): Promise<boolean> {
  const isTerminalRef = isValidShellSessionName(terminalSessionId);
  if ((!isTerminalRef && !PROVIDER_AUTH_SESSION_PATTERN.test(terminalSessionId)) || !isIdentityCurrent()) return false;
  const handoff = Symbol();
  latestTerminalHandoff = handoff;
  const generation = captureRuntimeGeneration();
  const matchingSession = (sessions: ShellSessionSummary[]) => {
    const matches = sessions.filter((session) => isTerminalRef
      ? session.name === terminalSessionId : session.subtitle === terminalSessionId);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const openSession = (session: ShellSessionSummary) => {
    openTerminalSession(session.name);
    return true;
  };
  let sequence = useShellSessions.getState().loadSequence;
  let acceptedRevision: number | undefined;
  try {
    for (let attempt = 0; attempt < PROVIDER_TERMINAL_DISCOVERY_ATTEMPTS; attempt += 1) {
      if (latestTerminalHandoff !== handoff || !isIdentityCurrent() || !isCurrentRuntimeGeneration(generation)) return false;
      const currentBeforeRead = useShellSessions.getState();
      if (acceptedRevision !== undefined && currentBeforeRead.authoritativeRevision !== acceptedRevision) {
        const latest = matchingSession(currentBeforeRead.sessions);
        return latest?.status === "active" ? openSession(latest) : false;
      }
      const revision = currentBeforeRead.authoritativeRevision;
      sequence = useShellSessions.getState().loadSequence + 1;
      // Fence older polls; newer completed lists or deletions remain authoritative.
      useShellSessions.setState({ loadSequence: sequence, loading: true, error: null });
      const sessions: ShellSessionSummary[] = await readShellSessions(api);
      if (latestTerminalHandoff !== handoff || !isIdentityCurrent() || !isCurrentRuntimeGeneration(generation)) return false;
      const current = useShellSessions.getState();
      const superseded = current.authoritativeRevision !== revision;
      const authoritativeSessions = superseded ? current.sessions : sessions;
      if (!superseded) {
        useShellSessions.setState((state) => ({
          sessions,
          authoritativeRevision: state.authoritativeRevision + 1,
        }));
      }
      acceptedRevision = useShellSessions.getState().authoritativeRevision;
      const matching = matchingSession(authoritativeSessions);
      if (matching?.status === "active") return openSession(matching);
      if (authoritativeSessions.filter((session) => isTerminalRef
        ? session.name === terminalSessionId : session.subtitle === terminalSessionId).length > 1) return false;
      if (superseded || matching?.status === "exited" || matching?.status === "degraded") return false;
      if (attempt < PROVIDER_TERMINAL_DISCOVERY_ATTEMPTS - 1) {
        await new Promise((resolve) => setTimeout(resolve, PROVIDER_TERMINAL_DISCOVERY_INTERVAL_MS));
      }
    }
    return false;
  } catch (error) {
    console.warn("[provider-settings] Terminal handoff unavailable:", error instanceof Error ? error.name : typeof error);
    return false;
  } finally {
    if (latestTerminalHandoff === handoff && isCurrentRuntimeGeneration(generation)
      && useShellSessions.getState().loadSequence === sequence) {
      useShellSessions.setState({ loading: false });
    }
  }
}

export async function openDesktopProviderAgentSetup(
  api: ApiClient,
  harness: ProviderHarnessKind,
  isIdentityCurrent: () => boolean,
  terminalSignIn?: ProviderTerminalSignIn,
): Promise<boolean> {
  return openProviderAgentSetup({
    harness,
    terminalSignIn,
    getCatalog: () => api.get(canonicalChatProviderCatalogPath(true, true), {
      maxBytes: MAX_RESPONSE_BYTES, timeoutMs: FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs,
      signal: AbortSignal.timeout(FUNDED_AI_READINESS_TIMEOUTS.rendererRequestMs),
    }),
    openCommand: async (cmd) => {
      if (!isIdentityCurrent()) return false;
      const session = await useShellSessions.getState().create(api, { cmd });
      if (!session || !isIdentityCurrent()) return false;
      return openExistingProviderTerminalSession(api, session.name, isIdentityCurrent);
    },
  });
}

export async function openDesktopGithubDeveloperDisconnect(
  api: ApiClient,
  account: string,
  isIdentityCurrent: () => boolean,
  signal: AbortSignal,
): Promise<boolean> {
  const isCurrent = () => !signal.aborted && isIdentityCurrent();
  const command = githubDeveloperDisconnectCommand(account);
  if (!isCurrent() || !command) return false;
  const ensured = await api.post<{ workspace?: { id?: unknown } }>("/api/terminal/workspaces/ensure", {},
    { signal, maxBytes: 64 * 1024, timeoutMs: 10_000, omitErrorBody: true });
  const workspaceId = TerminalWorkspaceIdSchema.safeParse(ensured?.workspace?.id);
  if (!isCurrent() || !workspaceId.success) return false;
  const response = await api.post<{ tab?: { id?: unknown } }>(`/api/terminal/workspaces/${workspaceId.data}/tabs`, {
    name: `disconnect-github-${crypto.randomUUID().slice(0, 8)}`,
    cwd: "projects",
    command,
  }, { signal, maxBytes: 64 * 1024, timeoutMs: 10_000, omitErrorBody: true });
  const tabId = TerminalTabIdSchema.safeParse(response?.tab?.id);
  if (!isCurrent() || !tabId.success) return false;
  return openExistingProviderTerminalSession(api, terminalRefKey({ workspaceId: workspaceId.data, tabId: tabId.data }), isCurrent);
}

type OpenExternal = (url: string) => Promise<unknown>;

function isStripeCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "checkout.stripe.com";
  } catch {
    return false;
  }
}

export async function openAiCreditCheckout(input: {
  api: ApiClient;
  runtimeSlot: string;
  packageId: "usd_5" | "usd_10" | "usd_25";
  requestId: string;
  openExternal?: OpenExternal;
  signal?: AbortSignal;
  isIdentityCurrent?: () => boolean;
}): Promise<boolean> {
  // Resolves false for any failure except a free owner's refusal, which rejects with FreeAiCreditUnavailableError.
  const timeout = AbortSignal.timeout(FUNDED_AI_CHECKOUT_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  try {
    if (input.isIdentityCurrent?.() === false) return false;
    signal.throwIfAborted();
    const result = await input.api.post<unknown>("/billing/ai-credit/checkout", {
      packageId: input.packageId,
      runtimeSlot: input.runtimeSlot,
      requestId: input.requestId,
    }, { maxBytes: MAX_CHECKOUT_RESPONSE_BYTES, timeoutMs: FUNDED_AI_CHECKOUT_TIMEOUT_MS, signal });
    signal.throwIfAborted();
    const url = result && typeof result === "object" ? (result as { url?: unknown }).url : undefined;
    if (!isStripeCheckoutUrl(url)) return false;
    if (input.isIdentityCurrent?.() === false) return false;
    const openExternal = input.openExternal ?? ((target) => invoke("shell:open-external", { url: target }));
    await openExternal(url);
    return true;
  } catch (error) {
    // A free owner's refusal is a typed error the shared panel shows with fixed copy.
    if (error instanceof AppError && error.httpStatus === 409 && error.detail === MATRIX_FREE_AI_CREDIT_UNAVAILABLE.code) {
      throw new FreeAiCreditUnavailableError();
    }
    console.warn("[ai-credit] Checkout unavailable:", error instanceof Error ? error.name : typeof error);
    return false;
  }
}

export async function openProviderAuthorizationPath(input: {
  authorizationPath: string;
  platformHost: string;
  runtimeSlot: string;
  openExternal?: OpenExternal;
}): Promise<boolean> {
  const action = ProviderConnectionAttemptActionSchema.safeParse({
    kind: "open_browser",
    authorizationPath: input.authorizationPath,
  });
  if (!action.success || action.data.kind !== "open_browser") return false;
  const url = buildGatewayUrl(input.platformHost, action.data.authorizationPath, input.runtimeSlot);
  try {
    if (new URL(url).protocol !== "https:") return false;
  } catch (error) {
    console.warn("[provider-settings] Invalid authorization URL:", error instanceof Error ? error.name : typeof error);
    return false;
  }
  try {
    const openExternal = input.openExternal ?? ((target) => invoke("shell:open-external", { url: target }));
    await openExternal(url);
    return true;
  } catch (error) {
    console.error(
      "[provider-settings] Could not open authorization page:",
      error instanceof Error ? error.name : typeof error,
    );
    return false;
  }
}
