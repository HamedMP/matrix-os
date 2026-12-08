import type { AppAiRouteRuntime } from "../../app-ai/runtime.js";
import type { BrainAnswerPort, BrainAnswerRoute } from "./service.js";

/**
 * Brain's identity in the owner's app-AI policy (`system/app-ai.json`).
 *
 * Grant decision: Brain needs the same owner grant as any other app. The only first-party rule the
 * app-AI runtime has is the default for the shipped office apps, which applies while no owner policy
 * exists and the installed copy under `~/apps` is the trusted first-party one. Brain is a built-in,
 * not an installed app, so that rule cannot vouch for it, and no default is invented here: until the
 * owner lists `brain` under app AI, Ask has no route and answers `no_route`.
 */
export const BRAIN_APP_AI_ID = "brain";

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
        const route = await appAi.resolveRoute(BRAIN_APP_AI_ID, signal);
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
        return (await appAi.generateOnRoute({ app: BRAIN_APP_AI_ID, routeId: route.routeId, prompt }, signal)).text;
      } catch (error: unknown) {
        // One generic failure for the caller; the route and its provider are never named.
        console.warn("[brain] ask completion refused or failed:", error instanceof Error ? error.name : typeof error);
        throw new Error("BrainAskRouteUnavailable");
      }
    },
  };
}
