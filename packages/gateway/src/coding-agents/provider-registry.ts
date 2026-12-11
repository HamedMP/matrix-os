import { providerAuthActions } from "./provider-auth-actions.js";
import {
  AgentProviderSummarySchema,
  ProviderIdSchema,
  SafeSetupActionSchema,
  type AgentProviderSummary,
  type SafeSetupAction,
} from "@matrix-os/contracts";
import {
  AgentCredentialStatusResponseSchema,
  type AgentCredentialSummary,
  type AgentId,
} from "../onboarding/activation-contracts.js";
import type { AgentCredentialStatusService } from "../onboarding/agent-credential-status.js";
import type { RequestPrincipal } from "../request-principal.js";
import { logCodingAgentWarning } from "./diagnostics.js";
import type { CodingAgentProviderAdapter } from "./thread-store.js";

const MAX_PROVIDERS = 8;
const MAX_CREDENTIAL_PROVIDERS = 3;
const DEFAULT_HEALTH_TIMEOUT_MS = 2_000;
const DEFAULT_CACHE_TTL_MS = 30_000;
const DEFAULT_MAX_CACHE_ENTRIES = 256;
const MAX_HEALTH_TIMEOUT_MS = 30_000;
const MAX_CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE_ENTRIES = 2_048;

interface HealthCacheEntry {
  checkedAt: string;
  expiresAt: number;
  ok: boolean;
}

type CredentialReadResult =
  | { state: "unconfigured"; agents: AgentCredentialSummary[] }
  | { state: "available"; agents: AgentCredentialSummary[] }
  | { state: "failed"; agents: [] };

export interface CodingAgentProviderRegistry {
  listProviders(principal: RequestPrincipal, providerId?: string): Promise<AgentProviderSummary[]>;
  invalidate(ownerId?: string, providerId?: string): void;
}

export interface CodingAgentProviderRegistryOptions {
  providers: readonly CodingAgentProviderAdapter[];
  agentCredentials?: Pick<AgentCredentialStatusService, "getStatus">;
  invalidateCredentialDetection?: () => void;
  now?: () => Date;
  healthTimeoutMs?: number;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
}

class ProviderCallTimeoutError extends Error {
  constructor() {
    super("Provider check timed out");
    this.name = "ProviderCallTimeoutError";
  }
}

function boundedInteger(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), max));
}

function fallbackSummary(providerId: string, checkedAt?: string): AgentProviderSummary {
  return AgentProviderSummarySchema.parse({
    id: providerId,
    displayName: "Coding agent",
    kind: "custom",
    availability: "unavailable",
    installStatus: "unknown",
    authStatus: "unknown",
    supportedModes: ["default"],
    defaultMode: "default",
    setupActions: [],
    lastCheckedAt: checkedAt,
  });
}

function displayNameForAgent(agent: AgentId): string {
  if (agent === "claude") return "Claude";
  if (agent === "codex") return "Codex";
  return "Hermes";
}

function kindForAgent(agent: AgentId): AgentProviderSummary["kind"] {
  if (agent === "claude") return "claude";
  if (agent === "codex") return "codex";
  return "custom";
}

function summaryFromCredential(credential: AgentCredentialSummary): AgentProviderSummary {
  return AgentProviderSummarySchema.parse(applyCredentialState({
    id: credential.agent,
    displayName: displayNameForAgent(credential.agent),
    kind: kindForAgent(credential.agent),
    availability: "unavailable",
    installStatus: "unknown",
    authStatus: "unknown",
    supportedModes: ["default", "review"],
    defaultMode: "default",
    setupActions: [],
    lastCheckedAt: credential.localCheckedAt ?? credential.verifiedAt ?? undefined,
  }, credential));
}

async function callWithTimeout<T>(
  timeoutMs: number,
  call: (signal: AbortSignal) => Promise<T> | T,
): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs);
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new ProviderCallTimeoutError());
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => call(signal))
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export function applyCredentialState(
  summary: AgentProviderSummary,
  credential: AgentCredentialSummary | undefined,
): AgentProviderSummary {
  if (!credential) return summary;
  switch (credential.status) {
    case "available":
      return {
        ...summary,
        installStatus: "installed",
        // Codex CLI status only observes local configuration. Keep the
        // operational route attemptable without claiming remote identity.
        authStatus: credential.agent === "codex" ? "unknown" : "authenticated",
      };
    case "missing":
      return {
        ...summary,
        availability: "setup_required",
        installStatus: "missing",
        authStatus: "missing",
      };
    case "auth_required":
      return {
        ...summary,
        availability: "auth_required",
        installStatus: "installed",
        authStatus: "missing",
      };
    case "expired":
    case "revoked":
      return {
        ...summary,
        availability: "auth_required",
        installStatus: "installed",
        authStatus: "expired",
      };
    case "failed":
    case "version_unsupported":
      return {
        ...summary,
        availability: "unavailable",
        installStatus: "failed",
        authStatus: "unknown",
      };
    case "check_failed":
    case "not_applicable":
      return {
        ...summary,
        availability: "unavailable",
        installStatus: "unknown",
        authStatus: "unknown",
      };
    default: {
      const unhandledStatus: never = credential.status;
      return unhandledStatus;
    }
  }
}

function shouldCheckHealth(summary: AgentProviderSummary): boolean {
  return summary.availability === "available" &&
    summary.installStatus === "installed" &&
    (summary.authStatus === "authenticated" || summary.kind === "codex");
}

export function createCodingAgentProviderRegistry(
  options: CodingAgentProviderRegistryOptions,
): CodingAgentProviderRegistry {
  if (options.providers.length > MAX_PROVIDERS) {
    throw new Error(`Coding-agent provider registry supports at most ${MAX_PROVIDERS} providers`);
  }
  const providers = options.providers.map((provider) => {
    ProviderIdSchema.parse(provider.providerId);
    return provider;
  });
  for (let index = 0; index < providers.length; index += 1) {
    if (providers.slice(0, index).some((provider) => provider.providerId === providers[index]!.providerId)) {
      throw new Error(`Duplicate coding-agent provider: ${providers[index]!.providerId}`);
    }
  }

  const now = options.now ?? (() => new Date());
  const healthTimeoutMs = boundedInteger(
    options.healthTimeoutMs,
    DEFAULT_HEALTH_TIMEOUT_MS,
    MAX_HEALTH_TIMEOUT_MS,
  );
  const cacheTtlMs = boundedInteger(options.cacheTtlMs, DEFAULT_CACHE_TTL_MS, MAX_CACHE_TTL_MS);
  const maxCacheEntries = boundedInteger(
    options.maxCacheEntries,
    DEFAULT_MAX_CACHE_ENTRIES,
    MAX_CACHE_ENTRIES,
  );
  const healthCache = new Map<string, HealthCacheEntry>();
  const healthRequests = new Map<string, object>(); // Bounded FIFO tokens fence obsolete health completions.

  function cacheKey(ownerId: string, providerId: string): string {
    return `${ownerId}:${providerId}`;
  }

  function cachedHealth(key: string, timestamp: number): HealthCacheEntry | undefined {
    const entry = healthCache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= timestamp) {
      healthCache.delete(key);
      return undefined;
    }
    healthCache.delete(key);
    healthCache.set(key, entry);
    return entry;
  }

  function storeHealth(key: string, entry: HealthCacheEntry): void {
    healthCache.delete(key);
    while (healthCache.size >= maxCacheEntries) {
      const oldest = healthCache.keys().next().value as string | undefined;
      if (!oldest) break;
      healthCache.delete(oldest);
    }
    healthCache.set(key, entry);
  }

  async function readCredentials(principal: RequestPrincipal): Promise<CredentialReadResult> {
    if (!options.agentCredentials) return { state: "unconfigured", agents: [] };
    try {
      const status = AgentCredentialStatusResponseSchema.parse(
        await options.agentCredentials.getStatus(principal.userId),
      );
      const agents: AgentCredentialSummary[] = [];
      for (const credential of status.agents) {
        if (agents.some((candidate) => candidate.agent === credential.agent)) continue;
        agents.push(credential);
        if (agents.length >= MAX_CREDENTIAL_PROVIDERS) break;
      }
      return { state: "available", agents };
    } catch (err: unknown) {
      logCodingAgentWarning("provider credential summary unavailable", err);
      return { state: "failed", agents: [] };
    }
  }

  async function readBaseSummary(
    provider: CodingAgentProviderAdapter,
    principal: RequestPrincipal,
    checkedAt: Date,
  ): Promise<{ summary: AgentProviderSummary; valid: boolean }> {
    if (!provider.getSummary) {
      return { summary: fallbackSummary(provider.providerId, checkedAt.toISOString()), valid: false };
    }
    try {
      const raw = await callWithTimeout(healthTimeoutMs, (signal) => provider.getSummary!({
        principal,
        now: () => checkedAt,
        signal,
      }));
      const summary = AgentProviderSummarySchema.parse(raw);
      if (summary.id !== provider.providerId) throw new Error("Provider summary id mismatch");
      return { summary, valid: true };
    } catch (err: unknown) {
      logCodingAgentWarning("provider summary invalid", err);
      return { summary: fallbackSummary(provider.providerId, checkedAt.toISOString()), valid: false };
    }
  }

  async function readSetupActions(
    provider: CodingAgentProviderAdapter,
    principal: RequestPrincipal,
    checkedAt: Date,
    fallback: SafeSetupAction[],
  ): Promise<SafeSetupAction[]> {
    if (!provider.buildSetupAction) return fallback;
    try {
      const actions = await callWithTimeout(healthTimeoutMs, (signal) => provider.buildSetupAction!({
        principal,
        now: () => checkedAt,
        signal,
      }));
      return SafeSetupActionSchema.array().max(6).parse(actions);
    } catch (err: unknown) {
      logCodingAgentWarning("provider setup actions unavailable", err);
      return fallback;
    }
  }

  async function readHealth(
    provider: CodingAgentProviderAdapter,
    principal: RequestPrincipal,
    checkedAt: Date,
  ): Promise<HealthCacheEntry> {
    const key = cacheKey(principal.userId, provider.providerId);
    const cached = cachedHealth(key, checkedAt.getTime());
    if (cached) return cached;

    if (!healthRequests.has(key) && healthRequests.size >= maxCacheEntries) {
      healthRequests.delete(healthRequests.keys().next().value!);
    }
    const request = {};
    healthRequests.delete(key);
    healthRequests.set(key, request);
    let ok = false;
    try {
      const result = provider.healthCheck
        ? await callWithTimeout(healthTimeoutMs, (signal) => provider.healthCheck!({
          principal,
          now: () => checkedAt,
          signal,
        }))
        : { ok: true };
      ok = result != null && typeof result === "object" && result.ok === true;
    } catch (err: unknown) {
      logCodingAgentWarning("provider health unavailable", err);
    }

    const entry = {
      ok,
      checkedAt: checkedAt.toISOString(),
      expiresAt: checkedAt.getTime() + cacheTtlMs,
    };
    if (healthRequests.get(key) === request) storeHealth(key, entry);
    return entry;
  }

  async function summaryForProvider(
    provider: CodingAgentProviderAdapter,
    principal: RequestPrincipal,
    credentials: CredentialReadResult,
  ): Promise<AgentProviderSummary> {
    const checkedAt = now();
    if (credentials.state === "failed") {
      return fallbackSummary(provider.providerId, checkedAt.toISOString());
    }
    const base = await readBaseSummary(provider, principal, checkedAt);
    if (!base.valid) return base.summary;

    const setupActions = await readSetupActions(
      provider,
      principal,
      checkedAt,
      base.summary.setupActions,
    );
    const credential = credentials.agents.find((candidate) => candidate.agent === provider.providerId);
    const credentialNormalized = applyCredentialState({ ...base.summary, setupActions }, credential);
    const normalized = {
      ...credentialNormalized,
      setupActions: providerAuthActions(credentialNormalized),
    };
    if (!shouldCheckHealth(normalized)) return AgentProviderSummarySchema.parse(normalized);

    const health = await readHealth(provider, principal, checkedAt);
    return AgentProviderSummarySchema.parse({
      ...normalized,
      availability: health.ok ? normalized.availability : "unavailable",
      lastCheckedAt: health.checkedAt,
    });
  }

  return {
    async listProviders(principal, providerId) {
      const credentials = await readCredentials(principal);
      const summaries = await Promise.all(
        providers.filter(provider => providerId === undefined || provider.providerId === providerId)
          .map(provider => summaryForProvider(provider, principal, credentials)),
      );
      if (credentials.state === "available") {
        for (const credential of credentials.agents) {
          if (credential.agent === "hermes" || providerId !== undefined && credential.agent !== providerId) continue;
          if (summaries.some((summary) => summary.id === credential.agent)) continue;
          summaries.push(summaryFromCredential(credential));
        }
      }
      return summaries.sort((left, right) => left.id.localeCompare(right.id));
    },
    invalidate(ownerId, providerId) {
      options.invalidateCredentialDetection?.();
      for (const cache of [healthCache, healthRequests]) for (const key of cache.keys()) {
        const matchesOwner = !ownerId || key.slice(0, key.lastIndexOf(":")) === ownerId;
        const matchesProvider = !providerId || key.endsWith(`:${providerId}`);
        if (matchesOwner && matchesProvider) cache.delete(key);
      }
    },
  };
}
