import type { MatrixFundedCredentialProvider } from "../../funded-ai-credential-manager.js";
import { resolveKernelCredentialSources } from "../../kernel-credentials.js";
import { generateSideChatText } from "../../chat/side-chat-generation.js";
import type { BrainAnswerPort } from "./service.js";

const LABELS = {
  matrix_included: "Matrix AI",
  owner_anthropic_key: "Your Anthropic key",
  owner_anthropic_profile: "Your Anthropic account",
  owner_claude_profile: "Your Claude account",
} as const;

/**
 * Ask on the owner's kernel AI access (the credential their Matrix agent already uses), through the
 * same tool-free completion path as side chat (Matrix AI via the funded API route). Google-origin
 * snippets are not sent in v1 (no google-data inference grant yet).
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
      return { available: state === "ready" || state === "unverified", label: LABELS[id], allowsGoogleData: false };
    },
    async complete(prompt, signal) {
      // Same completion path as side chat: Matrix AI goes through the funded API completion (it cannot
      // launch the SDK); owner credentials use the kernel's tool-free app text.
      return (await generateSideChatText({ homePath: options.homePath, fundedCredentialProvider: options.fundedProvider }, prompt, signal)).text;
    },
  };
}
