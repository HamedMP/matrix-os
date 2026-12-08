import type { AppAiRouteRuntime, BuiltInAppAiId } from "../../app-ai/runtime.js";
import type { BrainAnswerPort, BrainAnswerRoute } from "./service.js";

/**
 * Brain's reserved built-in identity in the owner's app-AI policy (`system/app-ai.json`).
 *
 * Grant decision (owner decision, 2026-12-08): Brain Ask is on by default and the owner can turn it
 * off. Brain is a built-in, not an installed app, so its grant is `builtIn.brain` in the policy and
 * not an entry in `apps`:
 *
 *   { "apps": [...], "builtIn": { "brain": false } }   // Ask off; absent or true means on
 *
 * The two namespaces never meet. The app bridge identifies an installed app by its slug and checks
 * `apps` only, so an installed app named `brain` gets nothing from this grant, and `"brain"` in
 * `apps` grants that app and nothing to Ask. The full policy shape is documented on the schema in
 * `app-ai/runtime.ts`.
 */
export const BRAIN_BUILT_IN_AI_ID: BuiltInAppAiId = "brain";

const UNAVAILABLE: BrainAnswerRoute = { available: false, label: "", allowsGoogleData: false };

/**
 * Ask on the owner's selected app-AI route (Q-3, S-5): the route their app-AI policy fixes, else
 * their active route. Tool-free text in, text out. Google-origin snippets are not sent in v1 (no
 * google-data inference grant yet).
 *
 * One route per ask: `describe` resolves the selected route and reports its label (the privacy page
 * shows the same one), and `complete` generates only while the selection still resolves to that
 * route. If the grant, the selection or its availability changed in between, or the route is not
 * one this adapter described, completion fails and no snippet leaves the computer.
 *
 * `appAi` is read per call because app AI starts after Brain in gateway startup; until it has
 * started (or when it failed to), Ask has no route.
 */
export function createKernelBrainAnswer(options: { appAi: () => AppAiRouteRuntime | null }): BrainAnswerPort {
  return {
    async describe(signal) {
      const appAi = options.appAi();
      if (!appAi) return UNAVAILABLE;
      try {
        const route = await appAi.resolveRoute(BRAIN_BUILT_IN_AI_ID, signal);
        return route ? { available: true, label: route.label, allowsGoogleData: false, routeId: route.id } : UNAVAILABLE;
      } catch (error: unknown) {
        // An unreadable policy or provider state is not a route: fail closed, keep the cause server-side.
        console.warn("[brain] ask route unavailable:", error instanceof Error ? error.name : typeof error);
        return UNAVAILABLE;
      }
    },
    async complete(prompt, signal, route) {
      const appAi = options.appAi();
      if (!appAi || !route?.available || !route.routeId) throw new Error("BrainAskRouteUnavailable");
      try {
        return (await appAi.generateOnRoute({ builtIn: BRAIN_BUILT_IN_AI_ID, routeId: route.routeId, prompt }, signal)).text;
      } catch (error: unknown) {
        // One generic failure for the caller; the route and its provider are never named.
        console.warn("[brain] ask completion refused or failed:", error instanceof Error ? error.name : typeof error);
        throw new Error("BrainAskRouteUnavailable");
      }
    },
  };
}
