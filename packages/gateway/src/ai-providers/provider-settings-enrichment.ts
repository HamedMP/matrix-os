import { timeSettingsStage } from "./settings-timing.js";
import { projectCanonicalNativeHarnessCatalog } from "./native-harness-canonical-projection.js";
import {
  FundedAiEffectivePolicySchema,
  FundedAiFundingSummarySchema,
  FundedAiRuntimeChatFundingSummaryResponseSchema,
  type AiProviderSnapshotV3,
  type ProviderGenericHarnessKind,
} from "@matrix-os/contracts";
import type { FundedAiFundingSummaryReader } from "../funded-ai-funding-summary-client.js";
import type { GenericHarnessModelCatalogReader } from "./generic-harness-model-catalog.js";

/** Independent reads run together; canonical state still gates funded projection. */
export async function readProviderSettingsEnrichment(input: {
  canonical: AiProviderSnapshotV3 | Promise<AiProviderSnapshotV3>;
  fundingSummary?: FundedAiFundingSummaryReader;
  genericModelCatalog?: GenericHarnessModelCatalogReader;
  catalogFailureHarnesses: Array<Extract<ProviderGenericHarnessKind, "pi" | "opencode">>;
  refresh: boolean;
  includeDisabledOpenCodeDiscovery?: boolean;
  includeDailyCreditSpend?: boolean;
}) {
  const [canonical, funded, genericModelCatalog] = await Promise.all([
    input.canonical,
    (async () => {
      if (!input.fundingSummary) return undefined;
      try {
        const state = await timeSettingsStage("funding_summary", () => input.fundingSummary!.getFundingSummary(input.includeDailyCreditSpend ? { includeDailyCreditSpend: true } : undefined));
        const chatAvailability = state.chatAvailability
          ? FundedAiRuntimeChatFundingSummaryResponseSchema.parse({ contractVersion: 1, ...state }).chatAvailability
          : undefined;
        return {
          fundingSummary: FundedAiFundingSummarySchema.parse(state.funding),
          fundedPolicy: FundedAiEffectivePolicySchema.parse(state.policy),
          ...(chatAvailability ? { chatAvailability } : {}),
        };
      } catch (error) {
        console.warn("[provider-settings] Matrix funding summary unavailable:",
          error instanceof Error ? error.name : "UnknownError");
        return undefined;
      }
    })(),
    (async () => {
      const canonical = await input.canonical;
      if (canonical.nativeHarnessCatalog) return projectCanonicalNativeHarnessCatalog(canonical.nativeHarnessCatalog);
      if (!input.genericModelCatalog) return undefined;
      try {
        return await input.genericModelCatalog.getCatalog({ refresh: input.refresh,
          ...(input.includeDisabledOpenCodeDiscovery ? { includeDisabledOpenCodeDiscovery: true } : {}) });
      } catch (error) {
        console.warn("[provider-settings] Generic harness model catalog unavailable:",
          error instanceof Error ? error.name : "UnknownError");
        return {
          providers: [],
          accessSources: [],
          failures: [...new Set(input.catalogFailureHarnesses)],
        };
      }
    })(),
  ]);
  const hasMatrixSource = canonical.accessSources.some((source) =>
    source.fundingKind === "matrix_included" || source.fundingKind === "matrix_addon");
  const entitledFunded = hasMatrixSource ? funded : undefined;
  return {
    ...(entitledFunded ? {
      fundingSummary: entitledFunded.fundingSummary,
      fundedPolicy: entitledFunded.fundedPolicy,
      ...(entitledFunded.chatAvailability ? { chatAvailability: entitledFunded.chatAvailability } : {}),
    } : {}),
    genericModelCatalog,
  };
}

export type ProviderSettingsEnrichment = Awaited<ReturnType<typeof readProviderSettingsEnrichment>>;
