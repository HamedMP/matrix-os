import { generateAppText } from "@matrix-os/kernel";
import type { MatrixFundedCredentialProvider } from "../funded-ai-credential-manager.js";
import { generateApiAppText } from "../app-ai/api-completion.js";
import { buildKernelCredentialLaunch, resolveKernelCredentialSources, type KernelCredentialAccessSourceId } from "../kernel-credentials.js";

/** The model every completion-only text call uses. */
export const SIDE_CHAT_MODEL_ID = "claude-sonnet-5";

/**
 * Completion-only model path. Matrix included access cannot launch the SDK.
 *
 * `expectedAccessSourceId` binds the call to a destination the caller already showed its owner:
 * the access source is resolved once here, and when it is not the expected one nothing is sent.
 */
export async function generateSideChatText(options: { homePath: string; fundedCredentialProvider?: MatrixFundedCredentialProvider;
  expectedAccessSourceId?: KernelCredentialAccessSourceId; env?: NodeJS.ProcessEnv },
  prompt: string, signal: AbortSignal): Promise<{ text: string }> {
  const env = options.env ?? process.env;
  const sources = await resolveKernelCredentialSources(options.homePath, env, options.fundedCredentialProvider);
  const accessSourceId = sources.selectedAccessSourceId;
  if (options.expectedAccessSourceId !== undefined && accessSourceId !== options.expectedAccessSourceId) throw new Error("SideChatRouteChanged");
  if (accessSourceId === "matrix_included") {
    return generateApiAppText({
      homePath: options.homePath,
      fundedCredentialProvider: options.fundedCredentialProvider,
      route: { harnessId: "claude_code", accountId: null, accessSourceId: "matrix_included", modelId: SIDE_CHAT_MODEL_ID },
      prompt, signal,
      revalidate: async () => (await resolveKernelCredentialSources(options.homePath, env,
        options.fundedCredentialProvider)).selectedAccessSourceId === "matrix_included",
    });
  }
  const launch = await buildKernelCredentialLaunch(options.homePath, env, accessSourceId,
    options.fundedCredentialProvider, { requestClass: "interactive" });
  if (!launch.env) throw new Error("SideChatCredentialsUnavailable");
  return generateAppText({ prompt, model: SIDE_CHAT_MODEL_ID, env: launch.env,
    signal: launch.fundedRunTimeoutMs ? AbortSignal.any([signal, AbortSignal.timeout(launch.fundedRunTimeoutMs)]) : signal });
}
