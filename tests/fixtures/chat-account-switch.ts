import { KyselyPGlite } from "kysely-pglite";
import {
  CanonicalProviderCatalogSchema, ProviderSettingsSnapshotSchema,
  type CanonicalProviderCatalog, type CanonicalProviderDriverKind, type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import { createCanonicalProviderCatalogFixture } from "../contracts/fixtures/canonical-chat";
import { CanonicalChatOrchestrator } from "../../packages/gateway/src/chat/orchestrator";
import {
  CanonicalChatProviderRegistry, CanonicalProviderRunEventSchema,
  type CanonicalChatProviderAdapter, type CanonicalProviderRunEvent, type CanonicalProviderRunInput,
} from "../../packages/gateway/src/chat/provider-adapter";
import { ChatRepository } from "../../packages/gateway/src/chat/repository";
import { createChatRunAccountProof } from "../../packages/gateway/src/chat/run-account-proof";
import { createChatAccountLimitProducer } from "../../packages/gateway/src/chat/account-limit-signal";
import { readChatSwitchSourceRun } from "../../packages/gateway/src/chat/account-switch-run";

/**
 * Shared world for the 5.5 mid-task switch suites: real PGlite Chat storage, the real
 * orchestrator and admission path, a schema-validated Provider Settings snapshot (the
 * account proof's only input) and scripted provider adapters that record their input.
 */
const at = "2026-12-10T09:00:00.000Z";
const later = "2026-12-10T09:30:00.000Z";
const readiness = { state: "ready", checkedAt: at, staleAfter: later, action: "none", safeReason: null } as const;
const usage = { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "account", reason: "provider_does_not_report", asOf: null } as const;
const dependencies = { activeChatCount: 0, resumableChatCount: 0, harnessInstanceCount: 1 };

const SOURCES = {
  owner_claude_profile: { kind: "provider_account", providerId: "anthropic", fundingKind: "owner_subscription", accountId: "owner_claude_profile" },
  owner_anthropic_key: { kind: "provider_account", providerId: "anthropic", fundingKind: "owner_api_key", accountId: "owner_anthropic" },
  // The native ChatGPT login exactly as the canonical V3 inventory names it (source owner_openai_profile, account owner_codex).
  owner_openai_profile: { kind: "provider_account", providerId: "openai", fundingKind: "owner_account", accountId: "owner_codex" },
  owner_openai_key: { kind: "provider_account", providerId: "openai", fundingKind: "owner_api_key", accountId: "owner_openai" },
  matrix_gateway: { kind: "matrix_gateway", providerId: "anthropic", fundingKind: "matrix_included", accountId: null },
  pi_native: { kind: "harness_profile", harness: "pi", providerId: "anthropic", fundingKind: "owner_account", accountId: null },
} as const;
export type FixtureSourceId = keyof typeof SOURCES;

const ACCOUNTS = [
  { id: "owner_claude_profile", providerId: "anthropic", authMethod: "terminal", accessSourceId: "owner_claude_profile" },
  { id: "owner_anthropic", providerId: "anthropic", authMethod: "api_key", accessSourceId: "owner_anthropic_key" },
  { id: "owner_codex", providerId: "openai", authMethod: "terminal", accessSourceId: "owner_openai_profile" },
  { id: "owner_openai", providerId: "openai", authMethod: "api_key", accessSourceId: "owner_openai_key" },
] as const;

type HarnessKind = "claude" | "codex" | "pi" | "opencode";
const ROUTE_MODEL = { anthropic: "claude-sonnet-5", openai: "gpt-5.6-sol" } as const;

/** One enabled harness per kind, routed through the named access source. */
export function accountSettings(routes: Partial<Record<HarnessKind, FixtureSourceId>>): ProviderSettingsSnapshot {
  return ProviderSettingsSnapshotSchema.parse({
    contractVersion: 1, projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: 1 },
    revision: 1, refreshedAt: at, access: { mode: "writable" }, supportedActions: [],
    harnessCatalog: ["hermes", "openclaw", "pi", "opencode"].map((harness) => ({ harness, displayName: harness,
      installState: "installed", available: true, runnable: true, setupAction: "none", safeReason: null })),
    modelProviders: Object.entries(ROUTE_MODEL).map(([id, model]) => ({ id, displayName: id,
      models: [{ id: model, displayName: model, enabled: true }] })),
    accessSources: Object.entries(SOURCES).map(([id, source]) => ({ id, ...source, displayName: id, readiness,
      eligibleModelIds: [ROUTE_MODEL[source.providerId]], usage })),
    accounts: ACCOUNTS.map((account) => ({ ...account, displayName: account.id, authState: "authenticated",
      lastCheckedAt: at, dependencies })),
    harnesses: (Object.entries(routes) as Array<[HarnessKind, FixtureSourceId]>).map(([harness, sourceId]) => {
      const source = SOURCES[sourceId];
      const accountIds = source.accountId ? ACCOUNTS.filter((account) => account.providerId === source.providerId).map((account) => account.id) : [];
      return { id: `harness_${harness}`, harness, displayName: harness, accentColor: null, enabled: true, version: "1.0.0",
        installState: "installed", authState: "authenticated", loginMethods: ["api_key"], recommendedLoginMethod: "api_key",
        connectivity: "online", accountIds, selectedAccountId: source.accountId, accessSourceId: sourceId,
        route: { kind: "configurable", providerId: source.providerId, modelId: ROUTE_MODEL[source.providerId] }, activeChatCount: 0 };
    }),
    gatewayPolicy: null,
  });
}

/** A mutable Settings reader: tests change the saved route between admissions. */
export function settingsSource(initial: ProviderSettingsSnapshot) {
  let current: ProviderSettingsSnapshot | Error = initial;
  return {
    set(next: ProviderSettingsSnapshot | Error) { current = next; },
    async getSnapshot() { if (current instanceof Error) throw current; return current; },
  };
}

const MODELS: Record<string, string[]> = {
  claude_code: ["claude-opus-5", "claude-sonnet-5"], codex: ["gpt-5.6-sol", "gpt-5.6-mini"],
  pi: ["anthropic:claude-sonnet-5"], opencode: ["anthropic:claude-sonnet-5"],
  matrix_pi: ["@cf/deepseek-ai/deepseek-v4.1-flash-1017", "anthropic:claude-sonnet-5"],
};

export function switchCatalog(instances: Array<{ id: string; driverKind: CanonicalProviderDriverKind }>): CanonicalProviderCatalog {
  const base = createCanonicalProviderCatalogFixture().instances[0]!;
  return CanonicalProviderCatalogSchema.parse({
    revision: "catalog_switch_1",
    drivers: [...new Set(instances.map((instance) => instance.driverKind))].map((kind) => ({
      kind, displayName: kind, adapterVersion: "1.0.0", capabilityClass: kind === "matrix_pi" ? "system_agent" : "coding_agent" })),
    instances: instances.map(({ id, driverKind }) => {
      const models = MODELS[driverKind]!;
      return { ...base, id, driverKind, displayName: id, catalogRevision: "catalog_switch_1",
        models: models.map((model) => ({ ...base.models[0]!, id: model, displayName: model })),
        defaultSelection: { instanceId: id, model: models[0]! } };
    }),
  });
}

export interface ScriptedAdapter extends CanonicalChatProviderAdapter {
  inputs: CanonicalProviderRunInput[];
  next: CanonicalProviderRunEvent[][];
}

/** Each start() replays the next queued script, or completes successfully. */
export function scriptedAdapter(driverKind: CanonicalProviderDriverKind): ScriptedAdapter {
  const adapter: ScriptedAdapter = {
    driverKind, stateSchemaVersion: 1, inputs: [], next: [],
    parseState: (value) => value, serializeState: (value) => value,
    async *start(input) {
      adapter.inputs.push(input);
      for (const event of adapter.next.shift() ?? [{ type: "run.completed", outcome: "completed" }]) {
        yield CanonicalProviderRunEventSchema.parse(event);
      }
    },
  };
  return adapter;
}

export async function createChatSwitchWorld(options: {
  settings: ProviderSettingsSnapshot;
  catalog: CanonicalProviderCatalog;
  drivers: CanonicalProviderDriverKind[];
  /** Real adapters replace the scripted one for their driver. */
  realAdapters?: CanonicalChatProviderAdapter[];
  /** WS-15's port as the production producer sees it. */
  port?: Parameters<typeof createChatAccountLimitProducer>[0]["port"];
  executorFor?: (world: { repository: ChatRepository; orchestrator: CanonicalChatOrchestrator; settings: ReturnType<typeof settingsSource>;
    catalog: () => CanonicalProviderCatalog }) => Parameters<typeof createChatAccountLimitProducer>[0]["executorFor"];
  orchestrator?: Partial<ConstructorParameters<typeof CanonicalChatOrchestrator>[0]>;
  /** A real Provider Settings store in place of the mutable snapshot, for the account proof. */
  harnessSettings?: Parameters<typeof createChatRunAccountProof>[0];
}) {
  const owner = { type: "personal" as const, ownerId: "owner_switch" };
  const principal = { userId: owner.ownerId, source: "jwt" as const };
  const pglite = await KyselyPGlite.create();
  const repository = new ChatRepository(pglite.dialect);
  await repository.bootstrap();
  const settings = settingsSource(options.settings);
  const adapters = Object.fromEntries(options.drivers.map((driver) => [driver, scriptedAdapter(driver)])) as Record<string, ScriptedAdapter>;
  const root = (projectId: string) => ({ ref: { kind: "project" as const, projectId },
    fingerprint: "a".repeat(64), primaryWorkspaceRoot: "/safe/project", projectSlug: projectId });
  let catalog = options.catalog;
  let orchestratorRef: CanonicalChatOrchestrator | undefined;
  const executorFor = options.executorFor?.({ repository, get orchestrator() { return orchestratorRef!; }, settings, catalog: () => catalog });
  const limits = createChatAccountLimitProducer({
    port: options.port ?? (() => null),
    readRun: (scope, chatId, runId) => readChatSwitchSourceRun(repository.kysely, scope, chatId, runId),
    ...(executorFor ? { executorFor } : {}),
  });
  const orchestrator = new CanonicalChatOrchestrator({ accountLimits: limits,
    repository, catalog: { getCatalog: async () => catalog },
    adapters: new CanonicalChatProviderRegistry([...Object.values(adapters)
      .filter((adapter) => !options.realAdapters?.some((real) => real.driverKind === adapter.driverKind)), ...options.realAdapters ?? []]),
    executionRoots: { resolve: async (_owner, ref) => root("projectId" in ref ? String(ref.projectId) : "project_switch"),
      revalidate: async (_owner, provenance) => root("projectId" in provenance.ref ? String(provenance.ref.projectId) : "project_switch") },
    runAccounts: createChatRunAccountProof(options.harnessSettings ?? settings), runtimeSlot: "primary",
    ...options.orchestrator,
  });
  orchestratorRef = orchestrator;
  return {
    owner, principal, repository, orchestrator, settings, adapters, limits,
    /** Every run finished and every limit report settled. */
    async settle() { await orchestrator.drain(); await limits.settled(); await orchestrator.drain(); },
    setCatalog(next: CanonicalProviderCatalog) { catalog = next; },
    async runRow(runId: string) {
      return repository.kysely.selectFrom("chat_runs").selectAll().where("id", "=", runId).executeTakeFirstOrThrow();
    },
    async close() {
      await orchestrator.close();
      await repository.kysely.destroy();
    },
  };
}
