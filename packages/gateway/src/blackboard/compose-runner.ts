/**
 * Runs one compose turn on its resolved route (see compose-routing.ts): the
 * owner's own Anthropic key through the kernel (Agent SDK, blackboard tools
 * only), or Matrix AI through the funded relay loop. Both use the same eight
 * tool definitions, registered from the turn's `BlackboardToolDeps`.
 */
import { blackboardToolDefinitions, runComposeKernelTurn } from "@matrix-os/kernel";
import type { FundedAdmissionQueue } from "../funded-ai/admission-queue.js";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import { buildKernelCredentialLaunch } from "../kernel-credentials.js";
import { ComposeModelError, runFundedComposeTurn } from "./compose-funded.js";
import type { ComposeRunner } from "./compose.js";

export function createComposeRunner(deps: {
  homePath: string;
  env: NodeJS.ProcessEnv;
  funded?: { provider: MatrixFundedCredentialProvider; admission?: FundedAdmissionQueue };
}): ComposeRunner {
  return async (input) => {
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
