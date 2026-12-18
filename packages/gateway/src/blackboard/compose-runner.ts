/**
 * Runs one compose turn on its resolved route (see compose-routing.ts): the
 * owner's own Anthropic key through the kernel (Agent SDK, blackboard tools
 * only), or Matrix AI through the funded relay loop. Both use the same eight
 * tool definitions, registered from the turn's `BlackboardToolDeps`. An own
 * subscription without tools (the Codex login) runs as one answer through
 * App AI, saved through the same deps (compose-single-shot.ts).
 */
import { blackboardToolDefinitions, runComposeKernelTurn } from "@matrix-os/kernel";
import type { FundedAdmissionQueue } from "../funded-ai/admission-queue.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import { buildKernelCredentialLaunch } from "../kernel-credentials.js";
import { ComposeModelError, runFundedComposeTurn } from "./compose-funded.js";
import type { ComposeRunner } from "./compose.js";
import type { OwnComposeRoute } from "./compose-routing.js";
import { runSingleShotComposeTurn } from "./compose-single-shot.js";

export function createComposeRunner(deps: {
  homePath: string;
  env: NodeJS.ProcessEnv;
  funded?: { provider: MatrixFundedCredentialProvider; admission?: FundedAdmissionQueue };
  /** The owner's own subscriptions through App AI. */
  ownAi?: { complete(input: { selection: OwnComposeRoute; prompt: string; signal: AbortSignal }): Promise<string> };
}): ComposeRunner {
  return async (input) => {
    if (input.route.runner === "single_shot") {
      const { ownAi } = deps;
      if (!ownAi || !input.route.selection) throw new ComposeModelError("model");
      return runSingleShotComposeTurn({
        deps: input.deps, system: input.system, prompt: input.prompt, viewId: input.viewId, isNewView: input.isNewView, signal: input.signal,
        selection: input.route.selection,
        ...(input.space ? { space: input.space } : {}),
        complete: async (request) => {
          try {
            return await ownAi.complete(request);
          } catch (error) {
            request.signal.throwIfAborted();
            console.warn("[blackboard/compose] own subscription unavailable:", error instanceof Error ? error.name : "unknown");
            throw new ComposeModelError("model");
          }
        },
      });
    }
    if (input.route.runner === "funded") {
      if (!deps.funded) throw new ComposeModelError("model");
      return runFundedComposeTurn({
        route: input.route, turnId: input.turnId, system: input.system, prompt: input.prompt, signal: input.signal,
        tools: blackboardToolDefinitions(input.deps), provider: deps.funded.provider,
        ...(deps.funded.admission ? { admission: deps.funded.admission } : {}),
      });
    }
    let env: Record<string, string | undefined> | undefined;
    try {
      ({ env } = await buildKernelCredentialLaunch(deps.homePath, deps.env, "owner_anthropic_key", undefined, { requestClass: "interactive" }));
    } catch (error) {
      console.warn("[blackboard/compose] owner credential unavailable:", error instanceof Error ? error.name : "unknown");
      throw new ComposeModelError("model");
    }
    if (!env) throw new ComposeModelError("model");
    return runComposeKernelTurn({ deps: input.deps, system: input.system, prompt: input.prompt, model: input.route.modelId, env, signal: input.signal });
  };
}
