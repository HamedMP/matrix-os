/**
 * Which model a compose turn runs on (spec 2797 → "Models and cost reuse what
 * Matrix already has"). Only routes the Provider V3 snapshot marks runnable,
 * resolved exactly as bots resolve them (`bots/route-resolver.ts`): Auto is
 * the owner's active choice, then Matrix AI's managed default, then the first
 * ready source. Two runners:
 *
 * - `kernel`: the Agent SDK with the owner's own Anthropic key. Billed by the
 *   owner's provider; no Matrix hold.
 * - `funded`: Matrix AI through the funded relay, like App AI and bots. Every
 *   request goes through the funded admission queue with the turn's claim key;
 *   the relay takes the budget hold and settles exact usage per request.
 *   (SDK launches never carry Matrix funding: see kernel-credentials.ts.)
 *
 * Bedrock-backed Matrix AI models are not offered yet: their relay accepts
 * only streamed chat completions, and compose reads bounded JSON replies.
 */
import { z } from "zod/v4";
import { MATRIX_BEDROCK_SOURCE_ID, isEffectiveBedrockModel, type AiProviderSnapshotV3 } from "@matrix-os/contracts";
import { BotRouteError, resolveBotRoute, resolveBotRouteForAccessSource, type ResolvedBotRoute } from "../bots/route-resolver.js";
import type { FundedAiFundingSummaryReader } from "../funded-ai-funding-summary-client.js";

export const ComposeModelSchema = z.union([
  z.literal("auto"),
  z.strictObject({ accessSourceId: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), modelId: z.string().min(1).max(200).regex(/^[A-Za-z0-9@/._:-]+$/) }),
]);
export type ComposeModel = z.infer<typeof ComposeModelSchema>;

export interface ComposeRoute {
  runner: "kernel" | "funded";
  api: "anthropic-messages" | "openai-completions";
  modelId: string;
  maxOutputTokens: number;
}

export interface ComposeRouteOption {
  accessSourceId: string;
  modelId: string;
  funded: boolean;
}

export type ComposeRefusalCode = "no_route" | "no_budget";

export class ComposeRefusal extends Error {
  constructor(readonly code: ComposeRefusalCode) {
    super(code);
    this.name = "ComposeRefusal";
  }
}

const MAX_OPTIONS = 64;

function compose(snapshot: AiProviderSnapshotV3, resolved: ResolvedBotRoute): ComposeRoute | null {
  const { modelId, api, maxOutputTokens } = resolved.route;
  if (api === "openai-responses") return null;
  if (resolved.accessSourceId === "matrix_included") {
    if (isEffectiveBedrockModel(snapshot, "matrix_included", modelId) || isEffectiveBedrockModel(snapshot, MATRIX_BEDROCK_SOURCE_ID, modelId)) return null;
    return { runner: "funded", api, modelId, maxOutputTokens };
  }
  if (resolved.accessSourceId === "owner_anthropic_key" && api === "anthropic-messages") return { runner: "kernel", api, modelId, maxOutputTokens };
  return null;
}

function exact(snapshot: AiProviderSnapshotV3, accessSourceId: string, modelId: string, now: number): ComposeRoute | null {
  try {
    return compose(snapshot, resolveBotRouteForAccessSource(snapshot, accessSourceId, modelId, now));
  } catch (error) {
    if (error instanceof BotRouteError) return null;
    throw error;
  }
}

/** Every route a compose turn can run on, for the composer's model picker. */
export function listComposeRoutes(snapshot: AiProviderSnapshotV3, now = Date.now()): ComposeRouteOption[] {
  const options: ComposeRouteOption[] = [];
  for (const source of snapshot.accessSources.slice(0, 32)) {
    for (const modelId of source.eligibleModelIds.slice(0, MAX_OPTIONS)) {
      const route = exact(snapshot, source.id, modelId, now);
      if (route) options.push({ accessSourceId: source.id, modelId, funded: route.runner === "funded" });
      if (options.length >= MAX_OPTIONS) return options;
    }
  }
  return options;
}

/** The route for `model`, or a `no_route` refusal. Never a route the snapshot does not mark runnable. */
export function resolveComposeRoute(snapshot: AiProviderSnapshotV3, model: ComposeModel, now = Date.now()): ComposeRoute {
  if (model !== "auto") {
    const route = exact(snapshot, model.accessSourceId, model.modelId, now);
    if (!route) throw new ComposeRefusal("no_route");
    return route;
  }
  try {
    const route = compose(snapshot, resolveBotRoute(snapshot, now));
    if (route) return route;
  } catch (error) {
    if (!(error instanceof BotRouteError)) throw error;
  }
  const first = listComposeRoutes(snapshot, now)[0];
  const route = first ? exact(snapshot, first.accessSourceId, first.modelId, now) : null;
  if (!route) throw new ComposeRefusal("no_route");
  return route;
}

/** Fails closed: an unreadable summary is no budget. Nothing is held by asking. */
export async function hasMatrixBudget(reader: FundedAiFundingSummaryReader, signal: AbortSignal): Promise<boolean> {
  try {
    const summary = await reader.getFundingSummary({ signal });
    if (summary.chatAvailability) return summary.chatAvailability.availableBalanceMicrousd > 0;
    return summary.funding.remainingBudgetMicrousd > 0 || summary.funding.remainingBalanceMicrousd > 0;
  } catch (error) {
    console.warn("[blackboard/compose] funding summary unavailable:", error instanceof Error ? error.name : "unknown");
    return false;
  }
}
