// Shared setup for the compose suites: a real repository on PGlite, the real
// service, hub, turn store and compose service, the real kernel tool
// definitions, and a scripted model in place of a provider.
import { vi } from "vitest";
import { KyselyPGlite } from "kysely-pglite";
import type { AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { blackboardToolDefinitions } from "../../../packages/kernel/src/tools/blackboard.js";
import { BlackboardRepository } from "../../../packages/gateway/src/blackboard/repository.js";
import { BlackboardService } from "../../../packages/gateway/src/blackboard/service.js";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";
import { createBlockCatalog, viewValidator } from "../../../packages/gateway/src/blackboard/validate.js";
import { ComposeService, type ComposeRunInput, type ComposeServiceDeps } from "../../../packages/gateway/src/blackboard/compose.js";
import { ComposeTurnStore } from "../../../packages/gateway/src/blackboard/compose-store.js";
import { COMPOSE_LIMITS, type ComposeLimits } from "../../../packages/gateway/src/blackboard/compose-turns.js";
import type { FundedAiFundingSummaryReader } from "../../../packages/gateway/src/funded-ai-funding-summary-client.js";
import { moneyView } from "../fixtures/money-view.js";

export const OWNER = "user_a";
export const OTHER = "user_b";
export const PRINCIPAL = { userId: OWNER, source: "jwt" as const };
export const SONNET = "claude-sonnet-5";
export const FLASH = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

const ready = { state: "ready", checkedAt: null, staleAfter: null, action: "none", safeReason: null };

/** A Provider V3 snapshot with the given ready sources: the owner's Anthropic key, Matrix AI's managed default, or none. */
export function snapshot(sources: Array<"owner_key" | "matrix">, active: { accessSourceId: string; modelId: string } | null = null): AiProviderSnapshotV3 {
  const accessSources = [
    ...(sources.includes("owner_key") ? [{ ...ready, id: "owner_anthropic_key", eligibleModelIds: [SONNET] }] : []),
    ...(sources.includes("matrix") ? [{ ...ready, id: "matrix_cloudflare", eligibleModelIds: [FLASH] }] : []),
  ];
  const models = [
    ...(sources.includes("owner_key") ? [{ id: SONNET, vendor: "anthropic", status: "current", capabilities: ["tools"], eligibleAccessSourceIds: ["owner_anthropic_key"] }] : []),
    ...(sources.includes("matrix") ? [{ id: FLASH, vendor: "deepseek", status: "current", capabilities: ["tools"], eligibleAccessSourceIds: ["matrix_cloudflare"] }] : []),
  ];
  return {
    active: { providerInstanceId: null, accessSourceId: active?.accessSourceId ?? null, modelId: active?.modelId ?? null },
    accessSources, models, instances: [],
  } as unknown as AiProviderSnapshotV3;
}

export function fundingSummary(availableMicrousd: number): FundedAiFundingSummaryReader & { getFundingSummary: ReturnType<typeof vi.fn> } {
  return {
    getFundingSummary: vi.fn(async () => ({
      funding: { remainingBudgetMicrousd: availableMicrousd, remainingBalanceMicrousd: 0 },
      policy: {},
      chatAvailability: { contractVersion: 1, asOf: "2026-12-16T00:00:00.000Z", eligibleBalanceMicrousd: availableMicrousd, availableBalanceMicrousd: availableMicrousd },
    })) as never,
  };
}

type Tool = (input: unknown) => Promise<{ isError: boolean; data: any }>;
export type Script = (tools: Record<string, Tool>, input: ComposeRunInput) => Promise<string | void>;

/** The real tool definitions of a turn, returning parsed JSON. */
export function toolsOf(input: ComposeRunInput): Record<string, Tool> {
  return Object.fromEntries(blackboardToolDefinitions(input.deps).map((definition) => [definition.name, async (args: unknown) => {
    const result = await definition.handler(args);
    const text = result.content[0]!.text;
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    return { isError: result.isError === true, data };
  }]));
}

/** Resolves when the turn's signal aborts. */
export function aborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

export async function until(check: () => boolean | Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export async function createHarness(options: {
  snapshot?: AiProviderSnapshotV3;
  funded?: { summary: FundedAiFundingSummaryReader };
  limits?: Partial<ComposeLimits>;
  now?: () => number;
  script?: Script;
  /** Owner-made blocks for the turn (rung 3); built on the harness's own database. */
  ownerBlocks?: (db: BlackboardRepository["kysely"]) => Promise<ComposeServiceDeps["ownerBlocks"]>;
  /** The design critic (stage 3). */
  critic?: ComposeServiceDeps["critic"];
  /** The owner's own-subscription routes (single-shot compose). */
  ownAi?: ComposeServiceDeps["ownAi"];
  /** A real runner in place of the scripted model. */
  runner?: (input: ComposeRunInput) => Promise<{ text: string; tokensIn: number; tokensOut: number }>;
} = {}) {
  const pglite = await KyselyPGlite.create();
  const catalog = createBlockCatalog();
  const repository = new BlackboardRepository(pglite.dialect, { validate: viewValidator(catalog) });
  await repository.bootstrap();
  const hub = new BlackboardSubscriptionHub();
  const frames: Array<Record<string, any>> = [];
  hub.connect({ connectionId: "shell", ownerId: OWNER, send: (message) => frames.push(JSON.parse(message)) });
  const service = new BlackboardService({ repository, catalog, hub, log: { warn: vi.fn() } });
  const store = new ComposeTurnStore(repository.kysely);
  const runs: ComposeRunInput[] = [];
  const state = { script: options.script ?? (async () => "Nothing to change.") as Script };
  const providers = { getSnapshot: vi.fn(async () => options.snapshot ?? snapshot(["owner_key"])) };
  const sampleSources = vi.fn(async () => ({ operations: [], samples: "" }));
  const run = vi.fn(async (input: ComposeRunInput) => {
    runs.push(input);
    if (options.runner) return options.runner(input);
    const text = await state.script(toolsOf(input), input);
    return { text: text ?? "", tokensIn: 10, tokensOut: 5 };
  });
  const ownerBlocks = options.ownerBlocks ? await options.ownerBlocks(repository.kysely) : undefined;
  const compose = new ComposeService({
    repository, service, hub, catalog, store, providers, run, sampleSources,
    ...(ownerBlocks ? { ownerBlocks } : {}),
    ...(options.critic ? { critic: options.critic } : {}),
    ...(options.ownAi ? { ownAi: options.ownAi } : {}),
    log: { warn: vi.fn() },
    limits: { ...COMPOSE_LIMITS, ...options.limits },
    ...(options.now ? { now: options.now } : {}),
    ...(options.funded ? { funded: options.funded } : {}),
  });
  async function createMoney(ownerId = OWNER) {
    const { id: _id, ...spec } = moneyView();
    return repository.createView(ownerId, { kind: "app", name: "Money", spec, createdBy: "owner" });
  }
  async function rows() {
    return repository.kysely.selectFrom("blackboard_compose_turn").selectAll().orderBy("created_at").execute();
  }
  return {
    repository, service, hub, frames, store, compose, runs, run, providers, sampleSources, createMoney, rows,
    setScript(script: Script) {
      state.script = script;
    },
    async close() {
      compose.close();
      await repository.destroy();
    },
  };
}
export type Harness = Awaited<ReturnType<typeof createHarness>>;
