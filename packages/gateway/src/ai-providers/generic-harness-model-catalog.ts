import { timeSettingsStage } from "./settings-timing.js";
import { openCodeOwnerDisabled } from "./opencode-discovery-policy.js";
import { createGenericNativeProfileObserver } from "./generic-native-profile-observation.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  ProviderAccessSourceSchema,
  ProviderModelProviderSchema,
  ProviderModelReferenceSchema,
  type ProviderAccessSource,
  type ProviderGenericHarnessKind,
  type ProviderModelProvider,
} from "@matrix-os/contracts";
import { buildAgentRuntimeEnvironment } from "../agent-launcher.js";
import {
  buildPiChildEnvironment,
  resolveOpenCodeCommand,
  resolvePiCommand,
} from "../coding-agents/pi-process-environment.js";

const COMMAND_TIMEOUT_MS = 5_000;
const OPENCODE_STARTUP_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_MODELS_PER_HARNESS = 256;
const MAX_MODELS_PER_PROVIDER = 256;
export const MAX_DISCOVERED_PROVIDERS = 24;
const CACHE_TTL_MS = 60_000;

export interface GenericHarnessModelRoute {
  providerId: string;
  providerDisplayName: string;
  modelId: string;
  modelDisplayName: string;
}

export interface GenericHarnessModelCatalog {
  nativeDefaults?: Partial<Record<"pi" | "opencode" | "hermes" | "openclaw", string>>;
  providers: ProviderModelProvider[];
  accessSources: ProviderAccessSource[];
  failures: Array<Extract<ProviderGenericHarnessKind, "pi" | "opencode" | "hermes" | "openclaw">>;
}

type CodingHarness = Extract<ProviderGenericHarnessKind, "pi" | "opencode">;
type RunCommand = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    timeoutMs: number;
    maxOutputBytes: number;
    env: Record<string, string>;
  },
) => Promise<{ stdout: string; stderr: string }>;

/** OpenCode's first model listing initializes its home. Keep one bounded process across foreground retries. */
function createOpenCodeProbe(run: RunCommand, homePath: string, now: () => Date) {
  let pending: Promise<GenericHarnessModelRoute[]> | undefined;
  let completedAt: number | undefined;
  return async (env: Record<string, string>, waitForCompletion: boolean) => {
    if (!pending || (completedAt !== undefined && +now() - completedAt >= CACHE_TTL_MS)) {
      completedAt = undefined;
      pending = timeSettingsStage("opencode_models", () => run(resolveOpenCodeCommand(undefined, env), ["models"], {
        cwd: homePath, timeoutMs: OPENCODE_STARTUP_TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT_BYTES,
        env: { ...env, NO_COLOR: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1", OPENCODE_DISABLE_AUTOUPDATE: "1" },
      })).then(result => parseOpenCodeModelCatalog(result.stdout)).finally(() => { completedAt = +now(); });
    }
    const attempt = pending;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const routes = waitForCompletion ? await attempt : await Promise.race([attempt, new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), COMMAND_TIMEOUT_MS);
      })]);
      if (routes !== null && pending === attempt) pending = undefined;
      return routes;
    } catch (error) {
      if (pending === attempt) pending = undefined;
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

const execFileAsync = promisify(execFile);
const defaultRun: RunCommand = async (command, args, options) => {
  const result = await execFileAsync(command, args, {
    cwd: options.cwd,
    timeout: options.timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: options.maxOutputBytes,
    encoding: "utf8",
    env: options.env,
    windowsHide: true,
  });
  return { stdout: result.stdout, stderr: result.stderr };
};

function providerId(slug: string): string | null {
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(slug) && !slug.includes("..") ? slug : null;
}

function words(value: string): string[] {
  return value.split(/[-_\s]+/).filter(Boolean);
}

function displayWord(value: string): string {
  const lower = value.toLowerCase();
  if (lower === "ai") return "AI";
  if (lower === "api") return "API";
  if (lower === "glm") return "GLM";
  if (lower === "gpt") return "GPT";
  if (lower === "openai") return "OpenAI";
  if (lower === "opencode") return "OpenCode";
  if (lower === "deepseek") return "DeepSeek";
  if (/^v?\d+(?:\.\d+)*$/i.test(value)) return value.toUpperCase();
  return value.slice(0, 1).toUpperCase() + value.slice(1);
}

function providerDisplayName(slug: string): string {
  if (slug === "zai-coding-plan") return "Z.AI Coding Plan";
  return words(slug).map(displayWord).join(" ");
}

function modelDisplayName(slug: string): string {
  const leaf = slug.split("/").at(-1) ?? slug;
  const parts = words(leaf);
  if ((parts[0]?.toLowerCase() === "gpt" || parts[0]?.toLowerCase() === "glm")
    && /^\d/.test(parts[1] ?? "")) {
    return `${displayWord(parts[0]!)}-${parts[1]}${parts.slice(2).map((part) => ` ${displayWord(part)}`).join("")}`
      .slice(0, 120);
  }
  return parts.map(displayWord).join(" ").slice(0, 120);
}

function route(providerSlug: string, modelSlug: string): GenericHarnessModelRoute | null {
  const exactProvider = providerId(providerSlug);
  const modelId = `${providerSlug}:${modelSlug}`;
  if (exactProvider === null || !ProviderModelReferenceSchema.safeParse(modelId).success) return null;
  const providerName = providerDisplayName(providerSlug);
  const modelName = modelDisplayName(modelSlug);
  if (!providerName || !modelName) return null;
  const candidate = {
    providerId: exactProvider,
    providerDisplayName: providerName,
    modelId,
    modelDisplayName: modelName,
  };
  return ProviderModelProviderSchema.safeParse({
    id: candidate.providerId,
    displayName: candidate.providerDisplayName,
    models: [{ id: candidate.modelId, displayName: candidate.modelDisplayName, enabled: true }],
  }).success ? candidate : null;
}

export function parsePiModelCatalog(output: string): GenericHarnessModelRoute[] {
  const routes: GenericHarnessModelRoute[] = [];
  let providerColumn = -1;
  let modelColumn = -1;
  let tableWidth = 0;
  for (const raw of output.split(/\r?\n/)) {
    const columns = raw.trim().split(/\s+/);
    const normalized = columns.map((column) => column.toLowerCase().replace(/[^a-z]/g, ""));
    const nextProviderColumn = normalized.indexOf("provider");
    const nextModelColumn = normalized.indexOf("model");
    if (nextProviderColumn >= 0 && nextModelColumn >= 0) {
      providerColumn = nextProviderColumn;
      modelColumn = nextModelColumn;
      tableWidth = columns.length;
      continue;
    }
    // Pi also prints setup/diagnostic prose on stdout. Anchor parsing to the
    // advertised table schema instead of guessing from numeric/boolean cells,
    // whose formatting may change between valid CLI releases.
    if (providerColumn < 0 || modelColumn < 0 || columns.length !== tableWidth) continue;
    const provider = columns[providerColumn]!;
    const model = columns[modelColumn]!;
    if (!/^[a-z0-9][a-z0-9_.:-]*$/.test(provider)
      || !/^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/.test(model)) continue;
    const candidate = route(provider, model);
    if (candidate) routes.push(candidate);
    if (routes.length >= MAX_MODELS_PER_HARNESS) break;
  }
  return routes;
}

export function parseOpenCodeModelCatalog(output: string): GenericHarnessModelRoute[] {
  const routes: GenericHarnessModelRoute[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const value = raw.trim();
    const separator = value.indexOf("/");
    if (separator < 1 || separator === value.length - 1 || /\s/.test(value)) continue;
    const candidate = route(value.slice(0, separator), value.slice(separator + 1));
    if (candidate) routes.push(candidate);
    if (routes.length >= MAX_MODELS_PER_HARNESS) break;
  }
  return routes;
}

function mergeProviders(routes: readonly GenericHarnessModelRoute[]): ProviderModelProvider[] {
  const providers = new Map<string, ProviderModelProvider>();
  for (const item of routes) {
    if (!providers.has(item.providerId) && providers.size >= MAX_DISCOVERED_PROVIDERS) continue;
    const provider = providers.get(item.providerId) ?? {
      id: item.providerId,
      displayName: item.providerDisplayName,
      models: [],
    };
    if (provider.models.length < MAX_MODELS_PER_PROVIDER
      && !provider.models.some((model) => model.id === item.modelId)) {
      provider.models.push({ id: item.modelId, displayName: item.modelDisplayName, enabled: true });
    }
    providers.set(item.providerId, provider);
  }
  return [...providers.values()]
    .map((provider) => ProviderModelProviderSchema.parse(provider))
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
}

function providerRoutes(providers: readonly ProviderModelProvider[]): GenericHarnessModelRoute[] {
  return providers.flatMap((provider) => provider.models.map((model) => ({
    providerId: provider.id,
    providerDisplayName: provider.displayName,
    modelId: model.id,
    modelDisplayName: model.displayName,
  })));
}

function includesEveryRoute(
  providers: readonly ProviderModelProvider[],
  routes: readonly GenericHarnessModelRoute[],
): boolean {
  const modelsByProvider = new Map(
    providers.map((provider) => [
      provider.id,
      new Set(provider.models.map((model) => model.id)),
    ]),
  );
  return routes.every((item) => modelsByProvider.get(item.providerId)?.has(item.modelId) === true);
}

function projectSource(
  harness: CodingHarness,
  provider: ProviderModelProvider,
  now: Date,
): ProviderAccessSource {
  const checkedAt = now.toISOString();
  const staleAfter = new Date(now.getTime() + 5 * 60_000).toISOString();
  return ProviderAccessSourceSchema.parse({
    id: `harness_${harness}_${provider.id}`,
    kind: "harness_profile",
    harness,
    fundingKind: "owner_account",
    providerId: provider.id,
    accountId: null,
    displayName: `${harness === "pi" ? "Pi" : "OpenCode"} account`,
    readiness: {
      state: "ready",
      checkedAt,
      staleAfter,
      action: "none",
      safeReason: null,
    },
    eligibleModelIds: provider.models.map((model) => model.id),
    usage: {
      kind: "unavailable",
      authority: "unavailable",
      state: "not_applicable",
      scope: "access_source",
      reason: "provider_does_not_report",
      asOf: checkedAt,
    },
  });
}

interface CatalogOptions {
  homePath: string;
  enabledHarnesses: readonly CodingHarness[];
  run?: RunCommand;
  now?: () => Date;
  openCodeDisabled?: () => Promise<boolean>;
}

interface CatalogReadOptions { refresh?: boolean; includeDisabledOpenCodeDiscovery?: boolean }

export function createGenericHarnessModelCatalogReader(options: CatalogOptions) {
  const all = createConfiguredCatalogReader(options);
  if (!options.enabledHarnesses.includes("opencode")) return all;
  const openCodeDisabled = options.openCodeDisabled ?? (() => openCodeOwnerDisabled(options.homePath));
  const passive = createConfiguredCatalogReader({ ...options, enabledHarnesses: options.enabledHarnesses.filter(harness => harness !== "opencode") });
  return {
    renewObservations: all.renewObservations,
    async getCatalog(input: CatalogReadOptions = {}): Promise<GenericHarnessModelCatalog> {
      const reader = !input.includeDisabledOpenCodeDiscovery && await openCodeDisabled() ? passive : all;
      return reader.getCatalog(input);
    },
  };
}

function createConfiguredCatalogReader(options: CatalogOptions) {
  if (!options.homePath) throw new Error("Generic harness catalog home path is required");
  const enabled = [...new Set(options.enabledHarnesses)].filter(
    (harness): harness is CodingHarness => harness === "pi" || harness === "opencode",
  );
  const profileObservers = enabled.map((harness) => ({ harness, observe: createGenericNativeProfileObserver() }));
  const run = options.run ?? defaultRun;
  const now = options.now ?? (() => new Date());
  const readOpenCode = createOpenCodeProbe(run, options.homePath, now);
  let cached: { expiresAt: number; value: GenericHarnessModelCatalog } | null = null;

  async function observe(value: GenericHarnessModelCatalog, env: Record<string, string>): Promise<GenericHarnessModelCatalog> {
    const nativeDefaults: Partial<Record<CodingHarness, string>> = {};
    const selected = enabled.filter(harness => value.accessSources.some(source => source.harness === harness));
    const observations = await Promise.all(selected.map(async (harness) => ({ harness, result: await profileObservers.find((observer) => observer.harness === harness)!.observe({
      homePath: options.homePath, harness, providerIds: value.accessSources.filter((source) => source.harness === harness).map((source) => source.providerId),
      env, now: now(),
    }) })));
    for (const { harness, result } of observations) if (result.defaultModel) nativeDefaults[harness] = result.defaultModel;
    return { ...value, nativeDefaults, accessSources: value.accessSources.map((source) => {
      const observed = observations.find((entry) => entry.harness === source.harness)?.result.observations[source.providerId];
      return { ...source, localObservation: observed ?? { state: "unknown", checkedAt: null, staleAfter: null }, readiness: { state: "unknown" as const, checkedAt: null, staleAfter: null, action: "retry" as const, safeReason: "unknown" as const } };
    }) };
  }
  let inFlight: Promise<GenericHarnessModelCatalog> | undefined;
  async function discover(env: Record<string, string>, currentTime: Date, hasListing: boolean): Promise<GenericHarnessModelCatalog> {
    const results = await Promise.allSettled(enabled.map(async (harness) => {
      if (harness === "opencode") return { harness, routes: await readOpenCode(env, hasListing) };
      const result = await timeSettingsStage("pi_models", () => run(resolvePiCommand(undefined, env), [
        "--list-models", "--offline", "--no-extensions", "--no-skills",
        "--no-prompt-templates", "--no-context-files", "--no-approve",
      ], {
        cwd: options.homePath,
        timeoutMs: COMMAND_TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        env,
      }));
      return { harness, routes: parsePiModelCatalog(result.stdout) };
    }));
    let warming = false;
    const failures = new Set<CodingHarness>();
    const perHarness = new Map<CodingHarness, ProviderModelProvider[]>();
    for (let index = 0; index < results.length; index += 1) {
      const result = results[index]!;
      const harness = enabled[index]!;
      if (result.status === "fulfilled" && result.value.routes === null) {
        warming = true;
        failures.add(harness);
        continue;
      }
      if (result.status === "rejected" || !result.value.routes?.length) {
        console.warn(`[provider-settings] ${harness} model catalog unavailable`);
        failures.add(harness);
        continue;
      }
      const harnessProviders = mergeProviders(result.value.routes);
      if (!includesEveryRoute(harnessProviders, result.value.routes)) {
        console.warn(`[provider-settings] ${harness} model catalog exceeded provider limits`);
        failures.add(harness);
        continue;
      }
      perHarness.set(harness, harnessProviders);
    }
    let providers: ProviderModelProvider[] = [];
    const acceptedHarnesses = new Set<CodingHarness>();
    for (const [harness, harnessProviders] of perHarness) {
      const candidate = mergeProviders([
        ...providerRoutes(providers),
        ...providerRoutes(harnessProviders),
      ]);
      if (!includesEveryRoute(candidate, providerRoutes(harnessProviders))) {
        console.warn(`[provider-settings] ${harness} model catalog exceeded shared limits`);
        failures.add(harness);
        continue;
      }
      providers = candidate;
      acceptedHarnesses.add(harness);
    }
    const accessSources = [...perHarness].flatMap(([harness, harnessProviders]) =>
      acceptedHarnesses.has(harness)
        ? harnessProviders.map((provider) => projectSource(harness, provider, currentTime))
        : []);
    const value = { providers, accessSources, failures: [...failures] };
    cached = warming ? null : { expiresAt: +now() + CACHE_TTL_MS, value };
    return value;
  }
  return {
    /** Reobserve owner-local metadata without rerunning model discovery. */
    async renewObservations(value: GenericHarnessModelCatalog): Promise<GenericHarnessModelCatalog> {
      const env = buildPiChildEnvironment(buildAgentRuntimeEnvironment(options.homePath));
      return observe(value, env);
    },
    async getCatalog(input: CatalogReadOptions = {}): Promise<GenericHarnessModelCatalog> {
      const currentTime = now();
      const runtimeEnv = buildAgentRuntimeEnvironment(options.homePath);
      const env = buildPiChildEnvironment(runtimeEnv);
      env.NO_COLOR = "1";
      delete env.FORCE_COLOR;
      const previous = cached;
      if (!input.refresh && previous && previous.expiresAt > +currentTime) return observe(previous.value, env);
      const hasListing = Boolean(previous?.value.providers.length);
      if (!inFlight) {
        inFlight = discover(env, currentTime, hasListing).finally(() => { inFlight = undefined; });
        // Ordinary readers may leave immediately. Handle unexpected projection failures even
        // when there is no foreground waiter, and let the next request retry.
        void inFlight.catch((error: unknown) => {
          console.warn("[provider-settings] Model discovery failed:", error instanceof Error ? error.name : "UnknownError");
        });
      }
      if (!input.refresh && previous && hasListing) return observe(previous.value, env);
      return observe(await inFlight, env);
    },
  };
}

export type GenericHarnessModelCatalogReader = Pick<ReturnType<typeof createGenericHarnessModelCatalogReader>, "getCatalog">
  & Partial<Pick<ReturnType<typeof createGenericHarnessModelCatalogReader>, "renewObservations">>;
