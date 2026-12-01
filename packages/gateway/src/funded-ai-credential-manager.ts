import {
  FundedAiRuntimeCredentialIssueResponseSchema, FUNDED_AI_RELAY_CANDIDATE, fundedProductionRelayCandidateOrigin,
  MATRIX_PI_BEDROCK_GPT_OSS_120B_ID,
  parseIsolatedChatEnvelope, type IsolatedChatEnvelope,
  type FundedAiRequestClass,
  type FundedAiRuntimeCredentialIssueResponse,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RUN_MS = 10 * 60_000;
const MIN_RUN_MS = 60_000;
const MAX_RUN_MS = 10 * 60_000;
const EXPIRY_SAFETY_MS = 60_000;
const MAX_REFRESH_JITTER_MS = 30_000;
/** How long to keep using legacy `{}` issuance after the platform rejects request classes. */
const LEGACY_ISSUANCE_REPROBE_MS = 10 * 60_000;
const MAX_RESPONSE_BYTES = 16 * 1024;
const MAX_ATTEMPTS = 3;
const SAFE_MESSAGE = "Matrix AI is temporarily unavailable";

const HandleSchema = z.string().min(1).max(63).regex(/^[a-z0-9][a-z0-9-]*$/);
const IdentityValueSchema = z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);
const RuntimeSlotSchema = z.string().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/);
const AuthTokenSchema = z.string().min(32).max(512).regex(/^[A-Za-z0-9._~+/=-]+$/);

export interface FundedAiRuntimeConfig {
  issueUrl: string;
  fundingSummaryUrl: string;
  routeReadinessUrl: string;
  relayBaseUrl: string;
  runtimeAuthToken: string;
  identity: { ownerId: string; machineId: string; runtimeSlot: string };
  isolatedChat?: IsolatedChatEnvelope;
  maxRunMs: number;
  requestTimeoutMs: number;
}

export interface FundedAiCredentialLease {
  token: string;
  tokenId: string;
  expiresAt: string;
  relayBaseUrl: string;
  maxRunMs: number;
  /** Class the platform bound to this credential; legacy issuance is always interactive. */
  requestClass: FundedAiRequestClass;
}

interface IssuedFundedAiCredentialLease extends FundedAiCredentialLease {
  pilotRelayBaseUrl?: string;
}

function leaseForModel(issued: IssuedFundedAiCredentialLease, modelId: string | undefined): FundedAiCredentialLease {
  const { pilotRelayBaseUrl, ...lease } = issued;
  return pilotRelayBaseUrl && modelId === MATRIX_PI_BEDROCK_GPT_OSS_120B_ID
    ? { ...lease, relayBaseUrl: pilotRelayBaseUrl } : lease;
}

export interface MatrixFundedCredentialProvider {
  readonly enabled: true;
  readonly maxRunMs: number;
  getCredential(options: {
    requestClass: FundedAiRequestClass;
    modelId?: string;
    minValidityMs?: number;
    forceRefresh?: boolean;
    signal?: AbortSignal;
  }): Promise<FundedAiCredentialLease>;
  invalidate(tokenId?: string): void;
  close(): void;
}

export class FundedAiCredentialError extends Error {
  constructor() {
    super(SAFE_MESSAGE);
    this.name = "FundedAiCredentialError";
  }
}

export class FundedAiCredentialUnexpectedError extends Error {
  constructor(cause: unknown) {
    super("Matrix AI credential processing failed", { cause });
    this.name = "FundedAiCredentialUnexpectedError";
  }
}

export class FundedAiRuntimeConfigError extends Error {
  constructor(cause?: unknown) {
    super("Funded AI runtime is misconfigured", cause === undefined ? undefined : { cause });
    this.name = "FundedAiRuntimeConfigError";
  }
}

function parseConfigValue<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new FundedAiRuntimeConfigError(parsed.error);
  return parsed.data;
}

function boundedInteger(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new FundedAiRuntimeConfigError();
  }
  return value;
}

function parseServiceUrl(raw: string | undefined, originOnly: boolean): URL {
  if (!raw || raw.length > 2_048 || !/^[A-Za-z0-9:/._~%\[\]-]+$/.test(raw)) {
    throw new FundedAiRuntimeConfigError();
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new FundedAiRuntimeConfigError(error);
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1";
  if ((url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
    || url.username || url.password || url.search || url.hash
    || (originOnly && url.pathname !== "/")) {
    throw new FundedAiRuntimeConfigError();
  }
  return url;
}

export function loadFundedAiRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): FundedAiRuntimeConfig | undefined {
  if (env.MATRIX_FUNDED_AI_ENABLED !== "true" && env.MATRIX_FUNDED_AI_ENABLED !== "1") return undefined;
  const platform = parseServiceUrl(
    env.MATRIX_FUNDED_AI_PLATFORM_URL ?? env.PLATFORM_INTERNAL_URL,
    true,
  );
  const relay = parseServiceUrl(env.MATRIX_FUNDED_AI_RELAY_URL, false);
  const handle = parseConfigValue(HandleSchema, env.MATRIX_HANDLE);
  const runtimeAuthToken = parseConfigValue(AuthTokenSchema, env.MATRIX_FUNDED_AI_RUNTIME_TOKEN);
  const identity = {
    ownerId: parseConfigValue(IdentityValueSchema, env.MATRIX_CLERK_USER_ID),
    machineId: parseConfigValue(IdentityValueSchema, env.MATRIX_MACHINE_ID),
    runtimeSlot: parseConfigValue(RuntimeSlotSchema, env.MATRIX_RUNTIME_SLOT),
  };
  const issueUrl = new URL(
    `/internal/containers/${encodeURIComponent(handle)}/ai/funded-credential`,
    platform,
  );
  issueUrl.searchParams.set("runtimeSlot", identity.runtimeSlot);
  const fundingSummaryUrl = new URL(
    `/internal/containers/${encodeURIComponent(handle)}/ai/funding-summary`,
    platform,
  );
  fundingSummaryUrl.searchParams.set("runtimeSlot", identity.runtimeSlot);
  const routeReadinessUrl = new URL(
    `/internal/containers/${encodeURIComponent(handle)}/ai/route-readiness`,
    platform,
  );
  routeReadinessUrl.searchParams.set("runtimeSlot", identity.runtimeSlot);
  return {
    isolatedChat: parseIsolatedChatEnvelope(env.MATRIX_ISOLATED_CHAT_ENVELOPE),
    issueUrl: issueUrl.toString(),
    fundingSummaryUrl: fundingSummaryUrl.toString(),
    routeReadinessUrl: routeReadinessUrl.toString(),
    relayBaseUrl: relay.toString().replace(/\/$/, ""),
    runtimeAuthToken,
    identity,
    maxRunMs: boundedInteger(
      env.MATRIX_FUNDED_AI_RUN_TIMEOUT_MS,
      DEFAULT_MAX_RUN_MS,
      MIN_RUN_MS,
      MAX_RUN_MS,
    ),
    requestTimeoutMs: boundedInteger(
      env.MATRIX_FUNDED_AI_CREDENTIAL_TIMEOUT_MS,
      DEFAULT_REQUEST_TIMEOUT_MS,
      500,
      10_000,
    ),
  };
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new FundedAiCredentialError();
  if (!response.body) throw new FundedAiCredentialError();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch((error: unknown) => {
          console.warn(
            "[funded-ai-credentials] response cancellation failed:",
            error instanceof Error ? error.name : "UnknownError",
          );
        });
        throw new FundedAiCredentialError();
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new FundedAiCredentialError();
  }
}

async function discardResponse(response: Response): Promise<void> {
  await response.body?.cancel().catch((error: unknown) => {
    console.warn(
      "[funded-ai-credentials] response cancellation failed:",
      error instanceof Error ? error.name : "UnknownError",
    );
  });
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new FundedAiCredentialError());
    const abort = () => {
      clearTimeout(timer);
      reject(new FundedAiCredentialError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

function abortSignal(
  input: AbortSignal | undefined,
  timeoutMs: number,
  makeTimeoutSignal: (ms: number) => AbortSignal,
): AbortSignal {
  const timeout = makeTimeoutSignal(timeoutMs);
  return input ? AbortSignal.any([input, timeout]) : timeout;
}

export function createFundedAiCredentialManager(
  config: FundedAiRuntimeConfig,
  dependencies: {
    fetchFn?: typeof fetch;
    now?: () => number;
    random?: () => number;
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    makeTimeoutSignal?: (ms: number) => AbortSignal;
  } = {},
): MatrixFundedCredentialProvider {
  const fetchFn = dependencies.fetchFn ?? fetch;
  const now = dependencies.now ?? Date.now;
  const random = dependencies.random ?? Math.random;
  const sleep = dependencies.sleep ?? defaultSleep;
  const makeTimeoutSignal = dependencies.makeTimeoutSignal ?? AbortSignal.timeout;
  // One lease per class; both maps hold at most two entries.
  const cached = new Map<FundedAiRequestClass, IssuedFundedAiCredentialLease>();
  const inFlight = new Map<FundedAiRequestClass, Promise<IssuedFundedAiCredentialLease>>();
  let legacyIssuanceUntil = 0;
  let closed = false;
  const lifetime = new AbortController();

  function validateIssued(
    value: FundedAiRuntimeCredentialIssueResponse,
    minValidityMs: number,
  ): IssuedFundedAiCredentialLease {
    if (!value.policy.enabled
      || value.identity.ownerId !== config.identity.ownerId
      || value.identity.machineId !== config.identity.machineId
      || value.identity.runtimeSlot !== config.identity.runtimeSlot
      || Date.parse(value.credential.expiresAt) - now() < minValidityMs) {
      throw new FundedAiCredentialError();
    }
    const pilotRelayBaseUrl = value.relaySourceSha
      ? fundedProductionRelayCandidateOrigin(config.relayBaseUrl, value.relaySourceSha)
      : undefined;
    if (pilotRelayBaseUrl === null) throw new FundedAiCredentialError();
    return {
      token: value.credential.token,
      tokenId: value.credential.tokenId,
      expiresAt: value.credential.expiresAt,
      relayBaseUrl: config.relayBaseUrl,
      ...(pilotRelayBaseUrl ? { pilotRelayBaseUrl } : {}),
      maxRunMs: config.maxRunMs,
      requestClass: value.requestClass ?? "interactive",
    };
  }

  async function acquire(
    requestClass: FundedAiRequestClass,
    minValidityMs: number,
    callerSignal?: AbortSignal,
  ): Promise<IssuedFundedAiCredentialLease> {
    const callerAndLifetime = callerSignal
      ? AbortSignal.any([callerSignal, lifetime.signal])
      : lifetime.signal;
    const signal = abortSignal(callerAndLifetime, config.requestTimeoutMs, makeTimeoutSignal);
    let lastTransient = false;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      // Until every platform accepts classes, a rejected class body falls back to
      // legacy issuance (an interactive credential) and is re-probed later.
      const legacy = now() < legacyIssuanceUntil;
      try {
        const response = await fetchFn(config.issueUrl, {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            authorization: `Bearer ${config.runtimeAuthToken}`,
            "content-type": "application/json",
            accept: "application/json",
            [FUNDED_AI_RELAY_CANDIDATE.header]: FUNDED_AI_RELAY_CANDIDATE.version,
          },
          body: legacy ? "{}" : JSON.stringify({ requestClass }),
        });
        if (!response.ok) {
          await discardResponse(response);
          if (response.status === 400 && !legacy) {
            legacyIssuanceUntil = now() + LEGACY_ISSUANCE_REPROBE_MS;
            console.warn("[funded-ai-credentials] platform does not accept request classes; using legacy issuance");
            continue;
          }
          lastTransient = [429, 502, 503, 504].includes(response.status);
          if (!lastTransient) throw new FundedAiCredentialError();
        } else {
          let payload: unknown;
          try {
            payload = await readBoundedJson(response);
          } catch (error) {
            if (error instanceof FundedAiCredentialError) throw error;
            console.error(
              "[funded-ai-credentials] unexpected response processing failure:",
              error instanceof Error ? error.name : "UnknownError",
            );
            throw new FundedAiCredentialUnexpectedError(error);
          }
          const parsed = FundedAiRuntimeCredentialIssueResponseSchema.safeParse(payload);
          if (!parsed.success) throw new FundedAiCredentialError();
          return validateIssued(parsed.data, minValidityMs);
        }
      } catch (error) {
        if (error instanceof FundedAiCredentialError
          || error instanceof FundedAiCredentialUnexpectedError) throw error;
        lastTransient = !signal.aborted;
      }
      if (!lastTransient || attempt === MAX_ATTEMPTS - 1) break;
      const delay = 100 * (2 ** attempt) + Math.floor(random() * 100);
      await sleep(delay, signal);
    }
    throw new FundedAiCredentialError();
  }

  return {
    enabled: true,
    maxRunMs: config.maxRunMs,
    async getCredential(options) {
      if (closed) throw new FundedAiCredentialError();
      const requestClass = options.requestClass;
      const minValidityMs = Math.max(
        options.minValidityMs ?? config.maxRunMs + EXPIRY_SAFETY_MS,
        EXPIRY_SAFETY_MS,
      );
      const refreshJitter = Math.floor(random() * MAX_REFRESH_JITTER_MS);
      const current = cached.get(requestClass);
      // A legacy lease stands in for another class; once the fallback window ends, re-probe for a real class.
      const legacyExpired = current !== undefined && current.requestClass !== requestClass && now() >= legacyIssuanceUntil;
      if (!options.forceRefresh && current && !legacyExpired
        && Date.parse(current.expiresAt) - now() >= minValidityMs + refreshJitter) {
        return leaseForModel(current, options.modelId);
      }
      let pending = inFlight.get(requestClass);
      if (!pending) {
        pending = acquire(requestClass, minValidityMs, options.signal)
          .then((lease) => {
            if (closed) throw new FundedAiCredentialError();
            cached.set(requestClass, lease);
            return lease;
          })
          .finally(() => {
            inFlight.delete(requestClass);
          });
        inFlight.set(requestClass, pending);
      }
      return leaseForModel(await pending, options.modelId);
    },
    invalidate(tokenId) {
      for (const [requestClass, lease] of cached) {
        if (!tokenId || lease.tokenId === tokenId) cached.delete(requestClass);
      }
    },
    close() {
      closed = true;
      cached.clear();
      lifetime.abort();
    },
  };
}
