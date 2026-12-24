import type { Hono } from "hono";
import { createAppCapabilityRoutes } from "../app-capabilities/routes.js";
import { createRuntimeAppAi, isAppAiAllowed, type RuntimeAppAi } from "../app-ai/runtime.js";
import { createCodexProfileCompletion } from "../app-ai/codex-profile-completion.js";
import { createPiSdkAppCompletion } from "../app-ai/pi-sdk-completion.js";
import { createHermesAppCompletion } from "../app-ai/hermes-completion.js";
import { createBotIntegrationClient, type BotIntegrationTransport } from "../bots/integration-client.js";
import { requireRequestPrincipal } from "../request-principal.js";
import { createAppAiLifecycle } from "./app-ai-lifecycle.js";

type RuntimeOptions = Parameters<typeof createRuntimeAppAi>[0];
type SubscriptionSource = NonNullable<RuntimeOptions["chatGptPlanSource"]>;

export function createAppAiSubscriptionObservation(source: SubscriptionSource) {
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    const selection = source();
    return selection?.authority.observe(selection.ownerId);
  };
}

export function registerAppIntegrationCapabilities(app: Hono, options: {
  homePath: string;
  ownerIds: readonly string[];
  integrationTransport: BotIntegrationTransport | null;
}): void {
  app.route("/api/bridge/capabilities", createAppCapabilityRoutes({
    homePath: options.homePath,
    ownerIds: options.ownerIds,
    resolveOwner: context => requireRequestPrincipal(context).userId,
    integrations: options.integrationTransport ? createBotIntegrationClient(options.integrationTransport) : null,
    aiAllowed: identity => isAppAiAllowed(options.homePath, identity),
  }));
}

type CodexProfileOptions = Omit<Parameters<typeof createCodexProfileCompletion>[0], "homePath" | "executable" | "profileGuard"> & { executable?: string };

/**
 * Shared request lifetime drains all paths, including non-native completions
 * and in-process OS callers (`discover`/`generate`, e.g. the blackboard composer).
 */
export function registerAppAiCapabilities(app: Hono, options:
  Omit<RuntimeOptions, "piSdkCompletion" | "hermesCompletion" | "lifecycle" | "codexCompletion"> & {
    hermesRuntimeSource: Parameters<typeof createHermesAppCompletion>[0]["runtimeSource"];
    /** The owner's native Codex login; without an installed executable, Codex routes stay unavailable. */
    codexProfile?: CodexProfileOptions;
  }): Pick<RuntimeAppAi, "discover" | "generate"> & { close(): Promise<void> } {
  const { hermesRuntimeSource, codexProfile, ...runtimeOptions } = options;
  const lifecycle = createAppAiLifecycle();
  const pi = createPiSdkAppCompletion({ homePath: options.homePath });
  const hermes = createHermesAppCompletion({ homePath: options.homePath, runtimeSource: hermesRuntimeSource });
  const codex = codexProfile?.executable ? createCodexProfileCompletion({ ...codexProfile, executable: codexProfile.executable,
    homePath: options.homePath, ...(options.nativeProfileGuard ? { profileGuard: options.nativeProfileGuard } : {}) }) : undefined;
  const runtime = createRuntimeAppAi({
    ...runtimeOptions, lifecycle, piSdkCompletion: pi, hermesCompletion: hermes, ...(codex ? { codexCompletion: codex } : {}),
    // The paired adapter races caller cancellation. Retain the authority's
    // underlying work too, until real completion/cancellation settles.
    chatGptPlanSource: options.chatGptPlanSource ? () => {
      const source = options.chatGptPlanSource!();
      if (!source) return undefined;
      const authority = source.authority;
      return { ownerId: source.ownerId, authority: {
        observe: owner => lifecycle.track(() => authority.observe(owner)),
        resolve: (selection, owner, requestClass) => lifecycle.track(() => authority.resolve(selection, owner, requestClass)),
        revalidate: (binding, signal) => lifecycle.track(() => authority.revalidate(binding, signal)),
        infer: (binding, body, signal) => lifecycle.track(() => authority.infer(binding, body, signal)),
      } };
    } : undefined,
  });
  app.route("/api/bridge/ai", runtime.routes);
  // In-process callers share the drain and stop with the gateway.
  const bounded = (signal: AbortSignal) => AbortSignal.any([signal, lifecycle.signal]);
  return {
    discover: (identity, signal) => lifecycle.track(() => runtime.discover(identity, bounded(signal))),
    generate: (request, signal) => lifecycle.track(() => runtime.generate(request, bounded(signal))),
    async close(): Promise<void> {
      // Start every abort before awaiting any adapter. A failure must not skip
      // another drain; never interpret an exhausted grace window as completion.
      const results = await Promise.allSettled([lifecycle.close(), pi.close(), hermes.close()]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    },
  };
}

/** Adapter failures retain their own safety fences without stopping gateway cleanup. */
export async function closeAppAiCapabilities(
  runtime: { close(): Promise<void> },
  onError: (error: unknown) => void,
): Promise<void> {
  try { await runtime.close(); }
  catch (error: unknown) { onError(error); }
}
