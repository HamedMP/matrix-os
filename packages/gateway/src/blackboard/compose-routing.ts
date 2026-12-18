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
 * - `single_shot`: the owner's own subscription (the Codex or Claude login),
 *   through App AI's exact route, policy and revalidation. These cannot run
 *   the tool loop, so the turn asks for the whole view or patch in one answer
 *   (compose-single-shot.ts). Auto takes one when it is the owner's active
 *   route, or when neither Matrix AI nor the owner's key can run the turn.
 *
 * Bedrock-backed Matrix AI models are not offered yet: their relay accepts
 * only streamed chat completions, and compose reads bounded JSON replies.
 *
 * On Auto, a turn's weight may move it to a lighter or stronger model on the
 * same route (same access source and runner), when that route offers one: a
 * single-node edit goes light, a new app or an owner-made block goes strong.
 * An explicit model is never changed.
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

/** An App AI route (harness, account, access source, model) the owner can run on their own subscription. */
export interface OwnComposeRoute {
  harnessId: string;
  accountId: string | null;
  accessSourceId: string;
  modelId: string;
}

/** The owner's runnable own-subscription routes, and the one that is their active route, if any. */
export interface OwnComposeRoutes {
  routes: readonly OwnComposeRoute[];
  active: OwnComposeRoute | null;
}

export const NO_OWN_ROUTES: OwnComposeRoutes = { routes: [], active: null };

export interface ComposeRoute {
  runner: "kernel" | "funded" | "single_shot";
  api: "anthropic-messages" | "openai-completions" | "text";
  modelId: string;
  maxOutputTokens: number;
  /** `single_shot` only: the exact App AI route the turn runs on. */
  selection?: OwnComposeRoute;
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

export type ComposeWeight = "light" | "standard" | "strong";

const STRONG_REQUEST = /\b(?:app|tracker|crm|database)\b/i;
const NEW_BLOCK = /\b(?:make|build|create|design|write)\b[^.\n]{0,40}\b(?:block|widget|component)\b|\bfork\b|\bopen as code\b/i;

/** How much a turn asks for, from its request alone: read before the model runs. */
export function composeWeight(input: { text: string; viewId?: string; nodeIds?: readonly string[] }): ComposeWeight {
  const text = input.text.slice(0, 8_000);
  if (NEW_BLOCK.test(text) || (!input.viewId && STRONG_REQUEST.test(text))) return "strong";
  if (input.viewId && input.nodeIds?.length === 1) return "light";
  return "standard";
}

const LIGHT_MODEL = /haiku|flash|mini|nano|lite|small|instant/i;
const STRONG_MODEL = /opus|(?:^|[-_./])pro(?:$|[-_./])|ultra|large/i;

export function modelTier(modelId: string): ComposeWeight {
  if (LIGHT_MODEL.test(modelId)) return "light";
  if (STRONG_MODEL.test(modelId)) return "strong";
  return "standard";
}

/** A runnable model of the wanted tier on the same route as `base`, or `base`. */
function weighted(snapshot: AiProviderSnapshotV3, base: ComposeRoute, weight: ComposeWeight, now: number): ComposeRoute {
  if (weight === "standard" || modelTier(base.modelId) === weight) return base;
  for (const source of snapshot.accessSources.slice(0, 32)) {
    if (!source.eligibleModelIds.includes(base.modelId) || exact(snapshot, source.id, base.modelId, now)?.runner !== base.runner) continue;
    for (const modelId of source.eligibleModelIds.slice(0, MAX_OPTIONS)) {
      if (modelTier(modelId) !== weight) continue;
      const route = exact(snapshot, source.id, modelId, now);
      if (route && route.runner === base.runner && route.api === base.api) return route;
    }
  }
  return base;
}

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

const SINGLE_SHOT_MAX_OUTPUT = 16_000;

function singleShot(route: OwnComposeRoute): ComposeRoute {
  const { harnessId, accountId, accessSourceId, modelId } = route;
  return { runner: "single_shot", api: "text", modelId, maxOutputTokens: SINGLE_SHOT_MAX_OUTPUT, selection: { harnessId, accountId, accessSourceId, modelId } };
}

/** On Auto, when Matrix AI cannot pay for the turn: the owner's own subscription, if they have one. */
export function ownFallback(own: OwnComposeRoutes): ComposeRoute | null {
  const route = own.active ?? own.routes[0];
  return route ? singleShot(route) : null;
}

/** Every route a compose turn can run on, for the composer's model picker: the snapshot's, then the owner's own subscriptions. */
export function listComposeRoutes(snapshot: AiProviderSnapshotV3, now = Date.now(), own: OwnComposeRoutes = NO_OWN_ROUTES): ComposeRouteOption[] {
  const options: ComposeRouteOption[] = [];
  for (const source of snapshot.accessSources.slice(0, 32)) {
    for (const modelId of source.eligibleModelIds.slice(0, MAX_OPTIONS)) {
      const route = exact(snapshot, source.id, modelId, now);
      if (route) options.push({ accessSourceId: source.id, modelId, funded: route.runner === "funded" });
      if (options.length >= MAX_OPTIONS) return options;
    }
  }
  for (const route of own.routes) {
    if (options.length >= MAX_OPTIONS) break;
    if (!options.some((entry) => entry.accessSourceId === route.accessSourceId && entry.modelId === route.modelId)) {
      options.push({ accessSourceId: route.accessSourceId, modelId: route.modelId, funded: false });
    }
  }
  return options;
}

/** The route for `model`, or a `no_route` refusal. Never a route the snapshot does not mark runnable. */
export function resolveComposeRoute(snapshot: AiProviderSnapshotV3, model: ComposeModel, now = Date.now(), weight: ComposeWeight = "standard", own: OwnComposeRoutes = NO_OWN_ROUTES): ComposeRoute {
  if (model !== "auto") {
    const route = exact(snapshot, model.accessSourceId, model.modelId, now);
    if (route) return route;
    const picked = own.routes.find((entry) => entry.accessSourceId === model.accessSourceId && entry.modelId === model.modelId);
    if (!picked) throw new ComposeRefusal("no_route");
    return singleShot(picked);
  }
  if (own.active) return singleShot(own.active);
  try {
    const route = compose(snapshot, resolveBotRoute(snapshot, now));
    if (route) return weighted(snapshot, route, weight, now);
  } catch (error) {
    if (!(error instanceof BotRouteError)) throw error;
  }
  const first = listComposeRoutes(snapshot, now)[0];
  const route = first ? exact(snapshot, first.accessSourceId, first.modelId, now) : null;
  if (route) return weighted(snapshot, route, weight, now);
  const fallback = ownFallback(own);
  if (!fallback) throw new ComposeRefusal("no_route");
  return fallback;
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
