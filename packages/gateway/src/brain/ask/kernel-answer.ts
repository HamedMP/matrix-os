import type { MatrixFundedCredentialProvider } from "../../funded-ai-credential-manager.js";
import { resolveKernelCredentialSources, type KernelCredentialAccessSourceId } from "../../kernel-credentials.js";
import { generateSideChatText, SIDE_CHAT_MODEL_ID } from "../../chat/side-chat-generation.js";
import type { BrainAnswerPort, BrainAnswerRoute } from "./service.js";

const LABELS = {
  matrix_included: "Matrix AI",
  owner_anthropic_key: "Your Anthropic key",
  owner_anthropic_profile: "Your Anthropic account",
  owner_claude_profile: "Your Claude account",
} as const satisfies Record<KernelCredentialAccessSourceId, string>;

const routeIdFor = (id: KernelCredentialAccessSourceId) => `${id}:${SIDE_CHAT_MODEL_ID}`;

/**
 * Ask on the owner's kernel AI access (the credential their Matrix agent already uses), through the
 * same tool-free completion path as side chat (Matrix AI via the funded API route). Google-origin
 * snippets are not sent in v1 (no google-data inference grant yet).
 *
 * One route per ask: `describe` resolves the access source and reports it, and `complete` sends the
 * prompt only to that same access source. If the owner's selection changed in between, or the route
 * is not one this adapter described, completion fails and no snippet leaves the computer.
 */
export function createKernelBrainAnswer(options: {
  homePath: string;
  fundedProvider?: MatrixFundedCredentialProvider;
  env?: NodeJS.ProcessEnv;
}): BrainAnswerPort {
  const env = options.env ?? process.env;
  return {
    async describe(signal) {
      signal.throwIfAborted();
      const sources = await resolveKernelCredentialSources(options.homePath, env, options.fundedProvider);
      const id = sources.selectedAccessSourceId;
      const state = id === "matrix_included" ? sources.matrixIncluded.state : id === "owner_anthropic_key" ? sources.ownerApiKey.state : sources.ownerProfile.state;
      return { available: state === "ready" || state === "unverified", label: LABELS[id], allowsGoogleData: false, routeId: routeIdFor(id) };
    },
    async complete(prompt, signal, route) {
      const accessSourceId = describedAccessSource(route);
      if (!accessSourceId) throw new Error("BrainAskRouteUnavailable");
      // Same completion path as side chat: Matrix AI goes through the funded API completion (it cannot
      // launch the SDK); owner credentials use the kernel's tool-free app text. The access source is
      // resolved once there and must be the described one, or nothing is sent.
      return (await generateSideChatText({ homePath: options.homePath, fundedCredentialProvider: options.fundedProvider,
        expectedAccessSourceId: accessSourceId, env }, prompt, signal)).text;
    },
  };
}

/** The access source of a route this adapter described as available, with the label it showed; otherwise null. */
function describedAccessSource(route: BrainAnswerRoute | undefined): KernelCredentialAccessSourceId | null {
  if (!route?.available) return null;
  for (const id of Object.keys(LABELS) as KernelCredentialAccessSourceId[]) {
    if (route.routeId === routeIdFor(id) && route.label === LABELS[id]) return id;
  }
  return null;
}
