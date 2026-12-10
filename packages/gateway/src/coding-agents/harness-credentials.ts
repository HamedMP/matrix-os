import {
  isNativeGenericHarnessCredentialRoute,
  isLocallyObservedNativeHarnessRoute,
  isLocallyObservedPiOwnerKeyRoute,
  isPortableGenericHarnessCredentialRoute,
  type ProviderHarnessKind,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import {
  buildKernelCredentialLaunch,
  KernelCredentialAccessSourceIdSchema,
  type KernelCredentialAccessSourceId,
  type KernelCredentialLaunch,
  type KernelFundingContext,
} from "../kernel-credentials.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import { hasNativeHarnessAuth } from "./native-harness-auth.js";

const PORTABLE_CREDENTIAL_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"] as const;
const SAFE_ERROR = "Selected coding harness access is unavailable";

export interface CodingHarnessCredentialLaunch {
  env: Record<string, string>;
  maxRunMs?: number;
}

export type CodingHarnessCredentialResolver = (
  signal?: AbortSignal,
) => Promise<CodingHarnessCredentialLaunch>;

type CredentialLaunchFn = (
  homePath: string,
  baseEnv: NodeJS.ProcessEnv,
  requestedAccessSourceId: KernelCredentialAccessSourceId | undefined,
  fundedProvider: MatrixFundedCredentialProvider | undefined,
  funding: KernelFundingContext,
) => Promise<KernelCredentialLaunch>;

interface HarnessSettingsReader {
  getSnapshot(): Promise<ProviderSettingsSnapshot>;
}

function portableEnvironment(value: Record<string, string | undefined> | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PORTABLE_CREDENTIAL_KEYS) {
    const candidate = value?.[key];
    if (typeof candidate === "string" && candidate.length > 0) env[key] = candidate;
  }
  return env;
}

export function createCodingHarnessCredentialResolver(options: {
  harness: Extract<ProviderHarnessKind, "pi" | "opencode">;
  homePath: string;
  settings: HarnessSettingsReader;
  baseEnv?: NodeJS.ProcessEnv;
  now?: () => Date;
  fundedProvider?: MatrixFundedCredentialProvider;
  resolveCredentialLaunch?: CredentialLaunchFn;
}): CodingHarnessCredentialResolver {
  const resolveCredentialLaunch = options.resolveCredentialLaunch ?? buildKernelCredentialLaunch;
  const baseEnv = options.baseEnv ?? process.env;

  return async (signal) => {
    signal?.throwIfAborted();
    const snapshot = await options.settings.getSnapshot();
    const enabled = snapshot.harnesses.filter(
      (candidate) => candidate.harness === options.harness && candidate.enabled,
    );
    if (enabled.length === 0) {
      if (!snapshot.harnesses.some((candidate) => candidate.harness === options.harness) && await hasNativeHarnessAuth(options.homePath, options.harness)) {
        signal?.throwIfAborted();
        return { env: {} };
      }
      throw new Error(SAFE_ERROR);
    }
    if (enabled.length !== 1) throw new Error(SAFE_ERROR);
    const harness = enabled[0]!;
    const source = snapshot.accessSources.find((candidate) => candidate.id === harness.accessSourceId);
    const now = options.now?.() ?? new Date();
    const localAttempt = isLocallyObservedNativeHarnessRoute(harness, source, now)
      || isLocallyObservedPiOwnerKeyRoute(harness, source, now);
    if (!localAttempt && (harness.authState !== "authenticated"
      || harness.connectivity !== "online")) {
      throw new Error(SAFE_ERROR);
    }
    if (isNativeGenericHarnessCredentialRoute(harness, source)) {
      // Pi/OpenCode own this profile under HOME. The child environment remains
      // allowlisted by the adapter and receives no gateway/provider secrets.
      return { env: {} };
    }
    if (!isPortableGenericHarnessCredentialRoute(harness, source, snapshot)) throw new Error(SAFE_ERROR);
    const managedGlm = harness.accessSourceId === "matrix_cloudflare";
    const parsedSource = KernelCredentialAccessSourceIdSchema.safeParse(managedGlm ? "matrix_included" : harness.accessSourceId);
    if (!parsedSource.success) throw new Error(SAFE_ERROR);
    const launch = await resolveCredentialLaunch(
      options.homePath,
      baseEnv,
      parsedSource.data,
      options.fundedProvider,
      // Harness credentials launch foreground coding Chat turns.
      { requestClass: "interactive" },
    );
    signal?.throwIfAborted();
    const env = portableEnvironment(launch.env);
    if (!env.ANTHROPIC_API_KEY) throw new Error(SAFE_ERROR);
    if (managedGlm && !env.ANTHROPIC_BASE_URL) throw new Error(SAFE_ERROR);
    return {
      env: managedGlm ? {
        OPENAI_API_KEY: env.ANTHROPIC_API_KEY,
        OPENAI_BASE_URL: `${env.ANTHROPIC_BASE_URL!.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1`,
      } : env,
      ...(launch.fundedRunTimeoutMs ? { maxRunMs: launch.fundedRunTimeoutMs } : {}),
    };
  };
}
