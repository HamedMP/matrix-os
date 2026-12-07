import { describe, expect, it, vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import {
  CanonicalProviderCatalogSchema,
  type AgentProviderSummary,
  type ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import type { AgentRuntimeSource } from "../../packages/gateway/src/agent-config/service.js";
import {
  createChatProviderCatalogService,
  validateChatProviderSelection,
} from "../../packages/gateway/src/chat/provider-catalog.js";
import { createNativeCodingModelCatalogSource } from "../../packages/gateway/src/chat/native-coding-model-catalog.js";
import { createAntigravityCliProbe } from "../../packages/gateway/src/coding-agents/antigravity-cli.js";
import type { RequestPrincipal } from "../../packages/gateway/src/request-principal.js";
import { executableChatDrivers } from "../../packages/gateway/src/server/provider-discovery-composition.js";
import { ChatRepository } from "../../packages/gateway/src/chat/repository.js";
import { captureChatFailureMetadata } from "../../packages/gateway/src/chat/failure-telemetry.js";
import { resolveLegacyThreadOwner } from "../../packages/gateway/src/notifications/canonical-thread.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat.js";

const principal: RequestPrincipal = { userId: "owner_1", source: "jwt" };
const NOW = new Date("2026-12-07T00:00:00.000Z");
const MODELS = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\n";

function antigravitySummary(availability: AgentProviderSummary["availability"] = "available", installStatus: AgentProviderSummary["installStatus"] = "installed"): AgentProviderSummary {
  return {
    id: "antigravity", displayName: "Antigravity", kind: "custom", availability, installStatus,
    authStatus: availability === "available" ? "authenticated" : "missing",
    supportedModes: ["default"], defaultMode: "default", setupActions: [],
  };
}

const runtimeSource: AgentRuntimeSource = async () => ({
  runtime: { selected: "hermes", transition: null, options: [] }, providers: [],
  messaging: { runtime: "hermes", provider: null, model: null, configured: false },
});

function harness(overrides: Partial<ProviderSettingsSnapshot["harnesses"][number]> = {}): ProviderSettingsSnapshot["harnesses"][number] {
  return {
    id: "harness_antigravity", harness: "antigravity", displayName: "Antigravity", accentColor: null, enabled: true,
    version: null, installState: "installed", authState: "authenticated", loginMethods: ["terminal"], recommendedLoginMethod: "terminal",
    connectivity: "online", accountIds: [], selectedAccountId: null, accessSourceId: "harness_antigravity",
    route: { kind: "fixed", providerId: "antigravity", modelId: "antigravity:gemini-4-neon-high" }, activeChatCount: 0,
    ...overrides,
  } as ProviderSettingsSnapshot["harnesses"][number];
}

function settings(harnesses: ProviderSettingsSnapshot["harnesses"]) {
  return {
    getSnapshot: async () => ({
      contractVersion: 1, revision: 1, refreshedAt: NOW.toISOString(), access: { mode: "writable" }, supportedActions: [],
      projectionOf: { contract: "AiProviderSnapshotV3", contractVersion: 3, revision: "providers_test" },
      harnessCatalog: [], modelProviders: [], accounts: [], harnesses, gatewayPolicy: null,
      accessSources: [{
        id: "harness_antigravity", kind: "harness_profile", harness: "antigravity", fundingKind: "owner_account",
        providerId: "antigravity", accountId: null, displayName: "Antigravity account",
        readiness: { state: "ready", checkedAt: NOW.toISOString(), staleAfter: new Date(+NOW + 60_000).toISOString(), action: "none", safeReason: null },
        eligibleModelIds: ["antigravity:gemini-4-neon-high", "antigravity:claude-opus-5-5-low"],
        usage: { kind: "unavailable", authority: "unavailable", state: "not_applicable", scope: "account", reason: "provider_does_not_report", asOf: null },
      }],
    }) as unknown as ProviderSettingsSnapshot,
  };
}

function service(options: {
  providers?: AgentProviderSummary[];
  harnesses?: ProviderSettingsSnapshot["harnesses"];
  executable?: Array<"antigravity" | "codex">;
  run?: ReturnType<typeof vi.fn>;
} = {}) {
  const run = options.run ?? vi.fn(async () => ({ status: "exited" as const, code: 0, stdout: MODELS, stderr: "" }));
  const probe = createAntigravityCliProbe({ homePath: "/home/matrix/home", resolveExecutable: async () => "/fake/agy", run, now: () => NOW });
  const catalog = createChatProviderCatalogService({
    codingProviders: { listProviders: vi.fn(async () => options.providers ?? [antigravitySummary()]), invalidate: vi.fn() },
    agentRuntimeSource: runtimeSource,
    harnessSettingsSource: settings(options.harnesses ?? [harness()]),
    executableDriverKinds: options.executable ?? ["antigravity"],
    codingModelCatalogSource: createNativeCodingModelCatalogSource({ homePath: "/home/matrix/home", antigravityProbe: probe }),
  });
  return { catalog, probe, run };
}

const antigravityOf = (catalog: { instances: Array<{ id: string }> }) => catalog.instances.find((instance) => instance.id === "antigravity_default");

describe("Antigravity in the Chat catalog", () => {
  it("advertises a read-only supervised Antigravity instance with live models, approvals, and its own connection label", async () => {
    const { catalog, probe, run } = service();
    const projected = CanonicalProviderCatalogSchema.parse(await catalog.getCatalog(principal));

    expect(projected.drivers).toContainEqual(expect.objectContaining({ kind: "antigravity", displayName: "Antigravity", capabilityClass: "coding_agent" }));
    expect(antigravityOf(projected)).toMatchObject({
      driverKind: "antigravity", displayName: "Antigravity", availability: "available", connectionLabel: "Antigravity account",
      workspaceRequirement: "project_required",
      models: [{ id: "antigravity:gemini-4-neon-high", displayName: "Gemini 4 Neon (High)" }, { id: "antigravity:claude-opus-5-5-low" }],
      defaultSelection: { instanceId: "antigravity_default", model: "antigravity:gemini-4-neon-high" },
      options: [],
      supports: {
        approvals: true, userInput: false, steering: "none", tools: [], attachments: ["file", "structured_ref"],
        interactionModes: ["default"], permissionModes: ["supervised"],
      },
    });
    // Settings and Chat share one bounded `agy models` run.
    await probe();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("admits a supervised selection that needs approvals and refuses any other permission mode", async () => {
    const { catalog } = service();
    const selection = { instanceId: "antigravity_default", model: "antigravity:claude-opus-5-5-low" };
    const scoped = await catalog.getCatalog(principal, selection);

    expect(scoped.instances.map((instance) => instance.id)).toEqual(["antigravity_default"]);
    expect(validateChatProviderSelection({ catalog: scoped, selection, requirements: { permissionMode: "supervised", approvals: true } }).ok).toBe(true);
    for (const permissionMode of ["auto", "auto_accept_edits", "full_access"]) {
      expect(validateChatProviderSelection({ catalog: scoped, selection, requirements: { permissionMode } }).ok).toBe(false);
    }
  });

  it("is absent when this computer does not run Antigravity Chat", async () => {
    const { catalog } = service({ providers: [] });
    const projected = await catalog.getCatalog(principal);
    expect(antigravityOf(projected)).toBeUndefined();
    expect(projected.drivers.map((driver) => driver.kind)).not.toContain("antigravity");
  });

  it("sends a missing install to the Agents & providers installer, never npm", async () => {
    const { catalog } = service({ providers: [antigravitySummary("setup_required", "missing")], harnesses: [] });
    expect(antigravityOf(await catalog.getCatalog(principal))).toMatchObject({
      availability: "setup_required", models: [],
      setupActions: [{ id: "antigravity_settings", kind: "open_settings", label: "Agents & providers" }],
    });
  });

  it("sends a signed-out owner to Agents & providers instead of installing again", async () => {
    const { catalog } = service({
      providers: [antigravitySummary("auth_required")],
      harnesses: [harness({ enabled: false, configuredEnabled: true, accessSourceId: null, authState: "unauthenticated" })],
    });
    expect(antigravityOf(await catalog.getCatalog(principal))).toMatchObject({
      availability: "auth_required", models: [],
      setupActions: [{ id: "antigravity_settings", kind: "open_settings", label: "Agents & providers" }],
    });
  });

  it("honors the Settings off switch", async () => {
    const { catalog } = service({ harnesses: [harness({ enabled: false, configuredEnabled: false })] });
    expect(antigravityOf(await catalog.getCatalog(principal))).toMatchObject({
      availability: "unavailable", unavailabilityReason: "disabled_in_settings", models: [],
    });
  });

  it("refuses a saved route that is not Antigravity's own fixed account route", async () => {
    const { catalog } = service({ harnesses: [harness({ accessSourceId: "matrix_included" })] });
    expect(antigravityOf(await catalog.getCatalog(principal))).toMatchObject({
      availability: "unavailable", unavailabilityReason: "runtime_not_runnable",
    });
  });

  it("is not runnable when the gateway did not register the Antigravity adapter", async () => {
    const { catalog } = service({ executable: ["codex"] });
    expect(antigravityOf(await catalog.getCatalog(principal))).toMatchObject({
      availability: "unavailable", unavailabilityReason: "runtime_not_runnable",
    });
  });

  it("is executable only where the confined adapter is registered with a thread store", () => {
    expect(executableChatDrivers([{ providerId: "antigravity" }], true)).toContain("antigravity");
    expect(executableChatDrivers([{ providerId: "antigravity" }], false)).not.toContain("antigravity");
    expect(executableChatDrivers([{ providerId: "codex" }], true)).not.toContain("antigravity");
  });
});

describe("Antigravity Chat runs", () => {
  it.each(["codex", "antigravity"] as const)("routes a %s approval notification to its canonical Chat run", async (driverKind) => {
    const repository = new ChatRepository((await KyselyPGlite.create()).dialect);
    try {
      await repository.bootstrap();
      const owner = { type: "personal" as const, ownerId: "owner_notify" };
      const { snapshot } = createCanonicalChatFixture("running");
      const chatId = snapshot.chat.id;
      await repository.create(owner, { id: chatId, clientRequestId: "req_notify", title: "Chat" });
      const { startedAt: _startedAt, ...run } = snapshot.runs[0]!;
      await repository.admitTurn(owner, { chatId, baseRevision: 0, message: snapshot.messages[0]!,
        turn: { ...snapshot.turns[0]!, status: "accepted" }, run: { ...run, driverKind, status: "accepted" } });

      expect(await resolveLegacyThreadOwner(repository.kysely, owner.ownerId, "thread_unbound", `req_${run.id.slice("run_".length)}`))
        .toEqual({ type: "canonical", chatId, runId: run.id });
    } finally {
      await repository.kysely.destroy();
    }
  });

  it("attributes an Antigravity failure to Antigravity, not to an unknown provider", () => {
    const { snapshot } = createCanonicalChatFixture("running");
    const run = { ...snapshot.runs[0]!, driverKind: "antigravity" as const, status: "failed" as const };
    expect(captureChatFailureMetadata("run.failed", { ...snapshot, runs: [run] } as never, run.id))
      .toMatchObject({ provider: "antigravity", errorCode: "run_failed" });
  });
});
