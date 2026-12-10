import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { generateAppText } from "@matrix-os/kernel";
import type { AiProviderSnapshotV3, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { MATRIX_BEDROCK_SOURCE_ID, AppAiInputSchema, AppAiRequestSchema, AppAiResultSchema, AppAiRouteSelectionSchema, isEffectiveBedrockModel, type AppAiInput, type AppAiResult, type AppAiRoutes, type AppAiRoute, type AppAiRouteSelection } from "@matrix-os/contracts";
import { buildKernelCredentialLaunch, resolveKernelCredentialSources } from "../kernel-credentials.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import type { FundedAdmissionQueue } from "../funded-ai/admission-queue.js";
import { requireRequestPrincipal } from "../request-principal.js";
import { MATRIX_INCLUDED_MODEL_IDS } from "../ai-providers/model-catalog.js";
import { KernelModelSchema } from "../kernel-settings.js";
import { readBoundedJsonFileWithIdentity } from "../bounded-json-file.js";
import { isTrustedFirstPartyApp } from "../app-capabilities/policy.js";
import { createAppAiRoutes } from "./routes.js";
import { appAiHarness, projectAppAiAuthorizationRoutes, routeSelection, sameAppAiRoute } from "./connected-routes.js";
import type { NativeProviderProfileGuard } from "../ai-providers/native-provider-profile-guard.js";
import { readSavedProviderSettingsConfiguration } from "../ai-providers/provider-settings-persistence.js";
import { generateClaudeProfileAppText } from "./claude-profile-completion.js";
import { generateApiAppText } from "./api-completion.js";
import type { createHermesAppCompletion } from "./hermes-completion.js";
import type { createPiSdkAppCompletion } from "./pi-sdk-completion.js";
import type { ChatGptPlanAuthority } from "../bots/chatgpt-plan.js";
import { CHATGPT_PLAN_SOURCE, projectChatGptPlanAppRoutes } from "./chatgpt-plan-projection.js";
import { generateChatGptPlanAppText } from "./chatgpt-plan-completion.js";
import type { ProviderSnapshotReadOptions } from "../ai-providers/snapshot-read-options.js";
/**
 * Built-in gateway features that use app AI for the owner. A built-in is not an installed app: its
 * grant lives under `builtIn` in the policy, never in `apps`, and only in-process gateway code can
 * name it (`createAppAiRouteRuntime`). The app bridge identifies a caller by its app slug and checks
 * `apps` only, so no installed app, whatever its slug, can present a built-in identity.
 */
export const BUILT_IN_APP_AI_IDS = ["brain", "brain-onboarding"] as const;
export type BuiltInAppAiId = (typeof BUILT_IN_APP_AI_IDS)[number];
/**
 * Owner app-AI policy, `~/system/app-ai.json` (strict: an unknown key makes the whole file invalid
 * and every grant fails closed):
 *
 *   {
 *     "apps": ["notes", "games/chess"],   // installed apps (by slug) allowed to use app AI
 *     "builtIn": { "brain": false, "brain-onboarding": true }, // independent, default-on grants
 *     "route": { harnessId, accountId, accessSourceId, modelId },  // optional fixed route for all grantees
 *     "model": "..."                      // optional legacy fixed model for apps (no route)
 *   }
 *
 * `builtIn.brain` is Brain Ask. It is default-on: with no file, no `builtIn` section, or no `brain`
 * key, Ask may use the owner's selected app-AI route. Only an explicit `false` revokes it, and it is
 * re-read before every send. `apps` and `builtIn` are separate namespaces: `"brain"` in `apps`
 * grants an installed app with that slug and nothing to Brain Ask; `builtIn.brain` grants Brain Ask
 * and nothing to any app. A legacy `model` without `route` names no owner-selected route, so
 * built-ins have none under it. `builtIn["brain-onboarding"]` controls Her independently.
 *
 * A future Settings writer must preserve installed-app grants when editing a built-in grant.
 * Preserve an existing `apps` list (including an explicit empty list). For the first policy
 * file, initialize `apps` from the effective first-party defaults before saving the override.
 */
const PolicySchema = z.strictObject({
    apps: z.array(AppAiRequestSchema.shape.app).max(100),
    builtIn: z.partialRecord(z.enum(BUILT_IN_APP_AI_IDS), z.boolean()).optional(),
    model: KernelModelSchema.optional(),
    route: AppAiRouteSelectionSchema.optional(),
});
type AppAiPolicy = z.infer<typeof PolicySchema>;
/** Who a grant is checked for: an installed app by slug, or a built-in by its reserved id. */
type AppAiGrantee = { kind: "app"; app: string } | { kind: "builtIn"; id: BuiltInAppAiId };
const appGrantee = (app: string): AppAiGrantee => ({ kind: "app", app });
function builtInGrantee(id: BuiltInAppAiId): AppAiGrantee {
    // Typed callers cannot pass anything else; an untyped one must not reach a grant by guessing.
    if (!BUILT_IN_APP_AI_IDS.includes(id))
        throw new Error("App AI access denied");
    return { kind: "builtIn", id };
}
function isGranted(policy: AppAiPolicy, grantee: AppAiGrantee): boolean {
    if (grantee.kind === "app")
        return policy.apps.includes(grantee.app);
    return BUILT_IN_APP_AI_IDS.includes(grantee.id) && policy.builtIn?.[grantee.id] !== false;
}
/**
 * Shipped first-party apps whose assistants need app AI out of the box. They
 * receive it only while no owner policy exists and only when the installed
 * copy is the visible, non-imported first-party app; an owner-written
 * system/app-ai.json is authoritative and can revoke it.
 */
const FIRST_PARTY_AI_DEFAULT_APPS = ["calendar", "docs", "sheets"] as const;
async function firstPartyDefaultPolicy(homePath: string): Promise<z.infer<typeof PolicySchema>> {
    const trusted = await Promise.all(FIRST_PARTY_AI_DEFAULT_APPS.map(async app => (await isTrustedFirstPartyApp(homePath, app)) ? [app] : []));
    return { apps: trusted.flat() };
}
async function readPolicy(homePath: string) {
    const path = join(homePath, "system/app-ai.json");
    try {
        await lstat(path);
    }
    catch (error) {
        if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT")
            return firstPartyDefaultPolicy(homePath);
        throw error;
    }
    const document = await readBoundedJsonFileWithIdentity(join(homePath, "system/app-ai.json"), 32768);
    if (document === null)
        throw new Error("Invalid app AI policy");
    return PolicySchema.parse(document.value);
}
/** The installed-app grant (`apps`), as the app bridge checks it. Never consults `builtIn`. */
export async function isAppAiAllowed(homePath: string, app: string): Promise<boolean> {
    return isGranted(await readPolicy(homePath), appGrantee(app));
}
interface RuntimeOptions {
    lifecycle?: NonNullable<Parameters<typeof createAppAiRoutes>[0]>['lifecycle'];
    homePath: string;
    ownerIds: readonly string[];
    fundedCredentialProvider?: MatrixFundedCredentialProvider;
    fundedAdmission?: FundedAdmissionQueue;
    providerSnapshotReader?: {
        getSnapshot(options?:ProviderSnapshotReadOptions): Promise<AiProviderSnapshotV3>;
    };
    providerSettingsReader?: {
        getSnapshot(options?:ProviderSnapshotReadOptions): Promise<ProviderSettingsSnapshot>;
    };
    fetchImpl?: typeof fetch;
    nativeProfileGuard?: NativeProviderProfileGuard;
    piSdkCompletion?: ReturnType<typeof createPiSdkAppCompletion>;
    hermesCompletion?: ReturnType<typeof createHermesAppCompletion>;
    chatGptPlanSource?: () => { ownerId: string; authority: ChatGptPlanAuthority } | undefined;
}
/** Stable identity of one app-AI route: harness, account, access source and model. */
export function appAiRouteId(route: AppAiRouteSelection): string {
    return JSON.stringify([route.harnessId, route.accountId, route.accessSourceId, route.modelId]);
}
/** The route an app's AI call would use right now, as shown to its owner. */
export interface AppAiResolvedRoute {
    id: string;
    /** Harness display name and model, e.g. "Matrix AI · <model>". No credential or account detail. */
    label: string;
    selection: AppAiRouteSelection;
}
/**
 * In-process app AI for built-in gateway features that act for the owner (Brain Ask). No HTTP, no
 * state. It serves built-in grants only (`builtIn` in the policy); an app slug is refused.
 */
export interface AppAiRouteRuntime {
    /** The built-in's selected, available route; null when the owner turned it off or no such route. */
    resolveRoute(builtIn: BuiltInAppAiId, signal: AbortSignal): Promise<AppAiResolvedRoute | null>;
    /**
     * Generates on the built-in's selected route only while it is still `routeId`, the id
     * `resolveRoute` returned. Grant, selection and availability are re-read here and again before
     * the prompt is sent; any difference throws and nothing is sent.
     */
    generateOnRoute(input: { builtIn: BuiltInAppAiId; routeId: string; prompt: string; revalidateSources?: () => Promise<boolean> }, signal: AbortSignal): Promise<AppAiResult>;
}
/** Owner app grant + exact live V3-derived route, rechecked after credentials/queue waits. */
function createAppAiCore(options: RuntimeOptions) {
    function selectedRoute(settings: ProviderSettingsSnapshot | undefined, canonical: AiProviderSnapshotV3 | undefined, policyRoute: AppAiRouteSelection | undefined, routes: AppAiRoute[]) {
        // A default is selected only by explicit owner policy or their exact V3
        // active route. There is no first-ready/cheapest/provider fallback.
        let selected: AppAiRouteSelection | undefined = policyRoute;
        if (!selected && canonical?.active?.providerInstanceId) {
            const instance = canonical.instances?.find(entry => entry.id === canonical.active.providerInstanceId);
            // V3 instance IDs and saved Settings IDs are independent. The active
            // driver is the binding; account/source/model alone can match other
            // harnesses, and array order conveys no owner intent.
            const activeHarness = instance?.driverId === "claude_code" || instance?.driverId === "kernel"
                ? "claude" : instance?.driverId;
            const candidates = settings?.harnesses.filter(entry => entry.harness === activeHarness
                && entry.accessSourceId === canonical.active.accessSourceId
                && entry.route.modelId === canonical.active.modelId
                && entry.selectedAccountId === instance?.accountId) ?? [];
            const available = candidates.filter(entry => routes.some(route => route.availability === "available"
                && sameAppAiRoute(route, {harnessId:entry.id,accountId:entry.selectedAccountId,accessSourceId:entry.accessSourceId!,modelId:entry.route.modelId})));
            // Multiple saved instances of one driver have no exact V3-to-Settings
            // identity mapping. Require explicit app policy rather than guess.
            const harness = available.length === 1 ? available[0] : undefined;
            if (harness)
                selected = { harnessId: harness.id, accountId: harness.selectedAccountId, accessSourceId: harness.accessSourceId!, modelId: harness.route.modelId };
            else if (canonical.active.accessSourceId === CHATGPT_PLAN_SOURCE && instance?.id === CHATGPT_PLAN_SOURCE)
                selected = { harnessId: CHATGPT_PLAN_SOURCE, accountId: instance.accountId, accessSourceId: CHATGPT_PLAN_SOURCE, modelId: canonical.active.modelId! };
            else if (instance?.driverId === "kernel" && candidates.length === 0 && canonical.active.accessSourceId?.startsWith("matrix_"))
                selected = { harnessId: "matrix_ai", accountId: null, accessSourceId: canonical.active.accessSourceId, modelId: canonical.active.modelId! };
        }
        return selected;
    }
    async function catalog(grantee: AppAiGrantee, signal: AbortSignal, intent?: { route?: AppAiRouteSelection; verify?: boolean }) {
        signal.throwIfAborted();
        const policy = await readPolicy(options.homePath);
        if (!isGranted(policy, grantee))
            throw new Error("App AI access denied");
        if (policy.model && !policy.route) return {settings:undefined,canonical:undefined,policy,routes:{routes:[],defaultRoute:null},allRoutes:[],sdkRoutes:[] as AppAiRouteSelection[]};
        let [settings, canonical] = await Promise.all([
            options.providerSettingsReader?.getSnapshot({includeNativeAccountMetadata:intent?.verify!==false,includeNativeAccountUsage:false,signal}), options.providerSnapshotReader?.getSnapshot(intent?.verify === false ? {includeNativeAccountMetadata:false,includeNativeAccountUsage:false,signal} : {signal}),
        ]);
        signal.throwIfAborted();
        const routes = projectAppAiAuthorizationRoutes(settings, canonical);
        const planSource = options.chatGptPlanSource?.();
        if (canonical?.instances?.some(instance=>instance.id===CHATGPT_PLAN_SOURCE)) routes.routes.push(...projectChatGptPlanAppRoutes(canonical, Boolean(planSource && options.ownerIds.includes(planSource.ownerId))));
        const managedReadiness=routes.routes.filter(entry=>entry.harnessId==="matrix_ai");
        if (policy.route) routes.routes = routes.routes.filter(entry=>sameAppAiRoute(entry,policy.route!));
        // Preserve default ambiguity checks against the complete authority projection.
        const projectedDefault = selectedRoute(settings, canonical, policy.route, routes.routes);
        // Generation has one exact route. Discovery alone checks every model.
        if (intent) {
            const selected = intent.route ?? projectedDefault;
            routes.routes = selected ? routes.routes.filter(entry => sameAppAiRoute(entry, selected)) : [];
        }
        const hermesChecks: Array<{providerId:string;accessSourceId:string;modelId:string;available:boolean}> = [];
        const sdkRoutes: AppAiRouteSelection[] = [];
        const sdkChecks: Array<{providerId:string;models:string[]}> = [];
        for (const route of routes.routes) {
            if (route.availability !== "available")
                continue;
            if (route.accessSourceId === CHATGPT_PLAN_SOURCE) continue;
            if (route.accessSourceId === "matrix_cloudflare" || route.accessSourceId === "matrix_included"
                || route.accessSourceId === MATRIX_BEDROCK_SOURCE_ID) {
                // App AI currently consumes non-streaming JSON; the Bedrock relay
                // deliberately accepts only bounded streaming chat completions.
                if (route.accessSourceId === MATRIX_BEDROCK_SOURCE_ID
                    || isEffectiveBedrockModel(canonical, route.accessSourceId, route.modelId)
                    || !options.fundedCredentialProvider?.enabled
                    || !managedReadiness.some(entry=>entry.accessSourceId===route.accessSourceId && entry.modelId===route.modelId && entry.availability==="available")) {
                    route.availability = "unavailable";
                    route.readiness = "unavailable";
                    route.reason = "completion_unavailable";
                }
                continue;
            }
            if (route.accessSourceId === "owner_anthropic_key")
                continue;
            let harness = settings && appAiHarness(settings, route);
            if (route.accessSourceId === "owner_claude_profile" && !options.nativeProfileGuard) {
                route.availability = "unavailable";
                route.readiness = "unavailable";
                route.reason = "completion_unavailable";
                continue;
            }
            if (harness?.harness === "hermes") {
                if (intent) {
                    // generate() proves the selected credential and physical model
                    // under its lease. Do not spend the request deadline probing it twice.
                    if (!options.hermesCompletion) { route.availability="unavailable";route.readiness="unavailable";route.reason="completion_unavailable"; }
                    continue;
                }
                const hermesProviderId=harness.route.providerId;
                let check=hermesChecks.find(entry=>entry.providerId===hermesProviderId && entry.accessSourceId===route.accessSourceId && entry.modelId===route.modelId);
                if(!check){
                    // Each alias needs its own proof. The projected authorization
                    // catalog bounds this array (128 harnesses × 256 models), and
                    // the caller deadline bounds lookups. Public pagination must
                    // not suppress a later exact owner-selected model.
                    const providerId=harness.route.providerId;
                    let available=false;
                    try {
                        let source=settings!.accessSources.find(entry=>entry.id===route.accessSourceId);
                        if(source?.localObservation?.staleAfter && Date.parse(source.localObservation.staleAfter)<=Date.now()) {
                            // Other harness probes can consume Hermes's five-second
                            // receipt window. Renew through authoritative readers.
                            [settings,canonical]=await Promise.all([options.providerSettingsReader?.getSnapshot({includeNativeAccountMetadata:false,includeNativeAccountUsage:false,signal}),options.providerSnapshotReader?.getSnapshot({signal})]);
                            harness=settings && appAiHarness(settings,route);
                            source=settings?.accessSources.find(entry=>entry.id===route.accessSourceId);
                        }
                        available=Boolean(options.hermesCompletion && canonical && source && harness && await options.hermesCompletion.probe({harness,source,canonical,signal}));
                    } catch(error){signal.throwIfAborted();console.warn("[app-ai] Hermes discovery unavailable",error instanceof Error?error.name:"UnknownError");}
                    check={providerId,accessSourceId:route.accessSourceId,modelId:route.modelId,available};hermesChecks.push(check); signal.throwIfAborted();
                }
                if(!check.available){route.availability="unavailable";route.readiness="unavailable";route.reason="completion_unavailable";}
                continue;
            }
            if (harness?.harness === "pi" && options.piSdkCompletion) {
                if (intent?.verify === false) continue;
                const piProviderId=harness.route.providerId;const piSettings=settings;
                let check = sdkChecks.find(entry=>entry.providerId===harness.route.providerId);
                if (!check) {
                    if (sdkChecks.length >= 128) throw new Error("App AI catalog unavailable");
                    const modelIds = [...new Set(routes.routes.filter(entry=>entry.availability==="available" && piSettings?.harnesses.some(candidate=>candidate.id===entry.harnessId && candidate.harness==="pi" && candidate.route.providerId===piProviderId && piSettings.accessSources.some(source=>source.id===candidate.accessSourceId && source.kind==="harness_profile"))).map(entry=>entry.modelId))];
                    let models: string[] = [];
                    try { models = await options.piSdkCompletion.probe({providerId:harness.route.providerId,modelIds,signal,revalidate:async()=>isGranted(await readPolicy(options.homePath),grantee)}); }
                    catch (error) { signal.throwIfAborted();console.warn("[app-ai] Pi SDK discovery unavailable",error instanceof Error?error.name:"UnknownError"); }
                    check={providerId:harness.route.providerId,models};sdkChecks.push(check);signal.throwIfAborted();
                }
                if (check.models.includes(route.modelId)) { sdkRoutes.push(routeSelection(route));continue; }
            }
            if(harness?.harness==="pi"){
                // Only the audited public SDK may complete this exact Pi route.
                // Missing/unsupported SDK or model is not CLI fallback authority.
                route.availability="unavailable";route.readiness="unavailable";route.reason="completion_unavailable";continue;
            }
            if(harness?.harness==="opencode"){
                // CLI flags/config are not an audited no-tools execution contract.
                // Portable managed/owner API sources took their safe HTTP path above.
                route.availability="unavailable";route.readiness="unavailable";route.reason="completion_unavailable";
            }
        }
        const selected = intent ? projectedDefault : selectedRoute(settings, canonical, policy.route, routes.routes);
        const exact = selected && routes.routes.find(entry => entry.availability === "available" && sameAppAiRoute(entry, selected));
        const authorizedRoutes=policy.route ? routes.routes.filter(entry=>sameAppAiRoute(entry,policy.route!)) : routes.routes;
        const publicRoutes = authorizedRoutes.slice(0,128);
        if (exact && !publicRoutes.some(entry=>sameAppAiRoute(entry,exact))) publicRoutes[publicRoutes.length>=128?127:publicRoutes.length]=exact;
        return { settings, canonical, policy, sdkRoutes, allRoutes:authorizedRoutes, routes: { routes:publicRoutes, defaultRoute: exact ? routeSelection(exact) : null } satisfies AppAiRoutes };
    }
    async function connected(grantee: AppAiGrantee, request: AppAiInput, signal: AbortSignal, expectedRouteId?: string,
        revalidateSources: () => boolean | Promise<boolean> = () => true) {
        const initial = await catalog(grantee, signal, { route: request.route });
        const route = request.route ?? initial.routes.defaultRoute;
        if (!route || !initial.allRoutes.some(entry => entry.availability === "available" && sameAppAiRoute(entry, route)))
            throw new Error("App AI route is unavailable");
        // A caller that already showed its owner a route generates on that one or not at all.
        if (expectedRouteId !== undefined && appAiRouteId(route) !== expectedRouteId)
            throw new Error("App AI route changed");
        const revalidate = async () => {
            const current = await catalog(grantee, signal, { route, verify: false });
            return (!current.policy.model || current.policy.route!==undefined) && (!current.policy.route || sameAppAiRoute(current.policy.route,route)) && current.allRoutes.some(entry => entry.availability === "available" && sameAppAiRoute(entry, route))
                && (request.route !== undefined || current.routes.defaultRoute !== null && sameAppAiRoute(current.routes.defaultRoute, route))
                && await revalidateSources();
        };
        if (route.accessSourceId === "matrix_cloudflare" || route.accessSourceId === "matrix_included" || route.accessSourceId === "owner_anthropic_key")
            return generateApiAppText({ ...options, route, prompt: request.prompt, signal, revalidate });
        if (route.accessSourceId === CHATGPT_PLAN_SOURCE) {
            const source = options.chatGptPlanSource?.();
            if (!source || !options.ownerIds.includes(source.ownerId) || !initial.canonical) throw new Error("App AI source unavailable");
            return generateChatGptPlanAppText({...source,app:grantee.kind==="app"?grantee.app:grantee.id,route,canonical:initial.canonical,prompt:request.prompt,signal,revalidate});
        }
        if (!initial.settings)
            throw new Error("App AI route unavailable");
        const harness = appAiHarness(initial.settings, route);
        if (harness.harness === "claude" && route.accessSourceId === "owner_claude_profile") {
            const email = initial.settings.accounts.find(account => account.id === route.accountId)?.connectionDetails?.email;
            if (!email || !options.nativeProfileGuard)
                throw new Error("App AI account unavailable");
            // Native Settings probes refuse competing writer leases. Under our own
            // lease, durable owner intent and the direct CLI identity proof are used.
            const savedIntentUnchanged = async () => {
                signal.throwIfAborted();
                const policy = await readPolicy(options.homePath);
                if (!isGranted(policy, grantee))
                    return false;
                if (policy.model !== initial.policy.model || JSON.stringify(policy.route) !== JSON.stringify(initial.policy.route))
                    return false;
                const saved = await readSavedProviderSettingsConfiguration(join(options.homePath, "system/ai-providers/settings.json"));
                if (!saved)
                    return true;
                const selected = saved.harnesses.find(entry => entry.id === route.harnessId);
                return selected?.enabled === true && selected.selectedAccountId === route.accountId && selected.accessSourceId === route.accessSourceId && selected.route.modelId === initial.settings!.harnesses.find(entry => entry.id === route.harnessId)?.route.modelId;
            };
            // An implicit selection is the owner's active route. The harness's own saved settings
            // stay valid after the owner switches to another harness, so the canonical active
            // selection is read again under the lease, at every check before the prompt is sent.
            const stillSelected = async () => {
                if (request.route || initial.policy.route)
                    return true;
                const current = await options.providerSnapshotReader?.getSnapshot({ includeNativeAccountMetadata: false, includeNativeAccountUsage: false, signal });
                return JSON.stringify(current?.active) === JSON.stringify(initial.canonical?.active);
            };
            const guardedRevalidate = async () => await savedIntentUnchanged() && await stillSelected() && await revalidateSources();
            return generateClaudeProfileAppText({ homePath: options.homePath, route, prompt: request.prompt, accountEmail: email, signal, profileGuard: options.nativeProfileGuard, revalidate: guardedRevalidate });
        }
        if (harness.harness === "hermes") {
            // Read both authoritative receipts immediately before credential proof;
            // earlier route projection can outlive the native five-second window.
            const current = await catalog(grantee, signal, { route, verify: false });
            if (!current.settings || !current.canonical || current.policy.model !== initial.policy.model
                || JSON.stringify(current.policy.route) !== JSON.stringify(initial.policy.route)
                || !current.allRoutes.some(entry => entry.availability === "available" && sameAppAiRoute(entry, route))
                || !request.route && (!current.routes.defaultRoute || !sameAppAiRoute(current.routes.defaultRoute, route))) throw new Error("App AI source unavailable");
            const refreshedHarness = appAiHarness(current.settings, route);
            const source=current.settings.accessSources.find(entry=>entry.id===route.accessSourceId);
            if(!options.hermesCompletion || !source) throw new Error("App AI source unavailable");
            const guardedRevalidate = async () => {
                signal.throwIfAborted();
                const policy=await readPolicy(options.homePath);
                if(!isGranted(policy, grantee) || policy.model!==initial.policy.model || JSON.stringify(policy.route)!==JSON.stringify(initial.policy.route)) return false;
                const saved=await readSavedProviderSettingsConfiguration(join(options.homePath,"system/ai-providers/settings.json"));
                const selected=saved ? saved.harnesses.find(entry=>entry.id===route.harnessId) : (await options.providerSettingsReader?.getSnapshot({includeNativeAccountMetadata:false,includeNativeAccountUsage:false,signal}))?.harnesses.find(entry=>entry.id===route.harnessId);
                if(!selected || !("configuredEnabled" in selected ? selected.configuredEnabled ?? selected.enabled : selected.enabled) || selected.harness!=="hermes" || selected.selectedAccountId!==null || selected.accessSourceId!==route.accessSourceId || selected.route.providerId!==harness.route.providerId || selected.route.modelId!==initial.settings!.harnesses.find(entry=>entry.id===route.harnessId)?.route.modelId) return false;
                if(!request.route && !policy.route){
                    const current=await options.providerSnapshotReader?.getSnapshot({includeNativeAccountMetadata:false,includeNativeAccountUsage:false,signal});
                    if(JSON.stringify(current?.active)!==JSON.stringify(initial.canonical?.active)) return false;
                }
                return true;
            };
            return options.hermesCompletion.generate({harness:refreshedHarness,source,canonical:current.canonical,prompt:request.prompt,signal,revalidate:guardedRevalidate,revalidateSources});
        }
        if (harness.harness === "pi" && options.piSdkCompletion && initial.sdkRoutes.some(entry=>sameAppAiRoute(entry,route))) {
            // A writer lease makes public discovery refuse competing work. Under
            // our own lease use durable owner intent; the worker independently
            // proves the exact physical model and locked credential lineage.
            const guardedRevalidate = async () => {
                signal.throwIfAborted();
                const policy = await readPolicy(options.homePath);
                if (!isGranted(policy, grantee) || policy.model!==initial.policy.model || JSON.stringify(policy.route)!==JSON.stringify(initial.policy.route)) return false;
                const saved = await readSavedProviderSettingsConfiguration(join(options.homePath,"system/ai-providers/settings.json"));
                const selected = saved ? saved.harnesses.find(entry=>entry.id===route.harnessId) : (await options.providerSettingsReader?.getSnapshot({includeNativeAccountMetadata:false,includeNativeAccountUsage:false,signal}))?.harnesses.find(entry=>entry.id===route.harnessId);
                if (!selected || selected.enabled!==true || selected.selectedAccountId!==route.accountId || selected.accessSourceId!==route.accessSourceId || selected.route.providerId!==harness.route.providerId || selected.route.modelId!==initial.settings!.harnesses.find(entry=>entry.id===route.harnessId)?.route.modelId) return false;
                if (!request.route && !policy.route) {
                    const current = await options.providerSnapshotReader?.getSnapshot({includeNativeAccountMetadata:false,includeNativeAccountUsage:false,signal});
                    if (JSON.stringify(current?.active)!==JSON.stringify(initial.canonical?.active)) return false;
                }
                return revalidateSources();
            };
            return options.piSdkCompletion.generate({providerId:harness.route.providerId,modelId:route.modelId,prompt:request.prompt,signal,revalidate:guardedRevalidate});
        }
        throw new Error("App AI completion unavailable");
    }
    return { catalog, connected };
}
export function createAppAiRouteRuntime(options: RuntimeOptions): AppAiRouteRuntime {
    const { catalog, connected } = createAppAiCore(options);
    return {
        async resolveRoute(builtIn, signal) {
            signal.throwIfAborted();
            const grantee = builtInGrantee(builtIn);
            const policy = await readPolicy(options.homePath);
            // A legacy fixed-model policy names no route: it runs on the kernel credential, which
            // is not an owner-selected app-AI route, so there is nothing to show or bind to.
            if (!isGranted(policy, grantee) || policy.model && !policy.route)
                return null;
            // Generation intent: only the selected route is checked, exactly as generate() does.
            const current = await catalog(grantee, signal, {});
            const selected = current.routes.defaultRoute;
            const route = selected && current.allRoutes.find(entry => entry.availability === "available" && sameAppAiRoute(entry, selected));
            if (!route)
                return null;
            const selection = routeSelection(route);
            return { id: appAiRouteId(selection), label: `${route.displayName} · ${route.modelId}`.slice(0, 120), selection };
        },
        async generateOnRoute(input, signal) {
            const grantee = builtInGrantee(input.builtIn);
            const request = AppAiInputSchema.parse({ prompt: input.prompt });
            const lifecycle = options.lifecycle;
            const bounded = lifecycle ? AbortSignal.any([signal, lifecycle.signal]) : signal;
            bounded.throwIfAborted();
            // No explicit route: the built-in's selected route is resolved again and every
            // revalidation requires it to stay the selection; `routeId` pins it to the shown one.
            const run = async () => AppAiResultSchema.parse(await connected(grantee, request, bounded, input.routeId, input.revalidateSources));
            return lifecycle ? lifecycle.track(run) : run();
        },
    };
}
export function createRuntimeAppAiRoutes(options: RuntimeOptions) {
    const { catalog, connected } = createAppAiCore(options);
    return createAppAiRoutes({
        lifecycle: options.lifecycle,
        authorizeOwner(context) {
            return options.ownerIds.includes(requireRequestPrincipal(context).userId);
        },
        async authorize(context, app) {
            const principal = requireRequestPrincipal(context);
            if (!options.ownerIds.includes(principal.userId))
                return false;
            return isAppAiAllowed(options.homePath, app);
        },
        // Every identity that arrives over the bridge is an app slug: it is checked against `apps` only.
        async discover(app, signal) { return (await catalog(appGrantee(app), signal)).routes; },
        async authorizeSelection(request) {
            const policy=await readPolicy(options.homePath);
            return Boolean(isGranted(policy, appGrantee(request.app)) && (!request.route || (policy.route ? sameAppAiRoute(policy.route,request.route) : !policy.model)));
        },
        async generate(request, signal) {
            const policy = await readPolicy(options.homePath);
            if (!isGranted(policy, appGrantee(request.app)))
                throw new Error("App AI access denied");
            if (request.route || policy.route || !policy.model)
                return connected(appGrantee(request.app), request, signal);
            // Historical policies preserve the exact Claude model and credential path.
            const sources = await resolveKernelCredentialSources(options.homePath, process.env, options.fundedCredentialProvider);
            if (sources.selectedAccessSourceId === "matrix_included" && !MATRIX_INCLUDED_MODEL_IDS.some(model => model === policy.model))
                throw new Error("Model is unavailable for selected access");
            const launch = await buildKernelCredentialLaunch(options.homePath, process.env, sources.selectedAccessSourceId, options.fundedCredentialProvider, { requestClass: "interactive" });
            signal.throwIfAborted();
            if (!launch.env)
                throw new Error("App AI credentials unavailable");
            const current = await readPolicy(options.homePath);
            if (!isGranted(current, appGrantee(request.app)) || current.model !== policy.model || current.route)
                throw new Error("App AI policy changed");
            return generateAppText({ prompt: request.prompt, model: policy.model, env: launch.env,
                signal: launch.fundedRunTimeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(launch.fundedRunTimeoutMs)]) : signal });
        },
    });
}
