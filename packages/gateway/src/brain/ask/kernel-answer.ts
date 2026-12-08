import { generateAppText } from "@matrix-os/kernel";
import type { MatrixFundedCredentialProvider } from "../../funded-ai-credential-manager.js";
import { buildKernelCredentialLaunch, resolveKernelCredentialSources } from "../../kernel-credentials.js";
import type { BrainAnswerPort } from "./service.js";

const LABELS = {
  matrix_included: "Matrix AI",
  owner_anthropic_key: "Your Anthropic key",
  owner_anthropic_profile: "Your Anthropic account",
  owner_claude_profile: "Your Claude account",
} as const;

/**
 * Ask on the owner's kernel AI access (the credential their Matrix agent already uses), with the
 * kernel's tool-free app-text completion. Matrix AI uses the included model; owner credentials use
 * the fastest model. Google-origin snippets are not sent in v1 (no google-data inference grant yet).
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
      const sources = await resolveKernelCredentialSources(options.homePath, env, options.fundedProvider);
      const launch = await buildKernelCredentialLaunch(options.homePath, env, sources.selectedAccessSourceId, options.fundedProvider, { requestClass: "interactive" });
      if (!launch.env) throw new Error("Brain answer credentials unavailable");
      const model = sources.selectedAccessSourceId === "matrix_included" ? "claude-sonnet-5" : "claude-haiku-4-5";
      const result = await generateAppText({ prompt, model, env: launch.env,
        signal: launch.fundedRunTimeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(launch.fundedRunTimeoutMs)]) : signal });
      return result.text;
    },
  };
}
