import { appOsFailure } from "@matrix-os/contracts/app-os";
import { registerOperationHandler } from "../public-api/operation-handlers.js";
import { readPrincipalRuntimeConfig } from "../request-principal.js";

/** Mount only once the gateway's growth storage has initialized. */
export function registerGrowthAvailability(input: {
  env: NodeJS.ProcessEnv;
  ownerIds: readonly string[];
  enabled(): Promise<boolean>;
}): () => void {
  const config = readPrincipalRuntimeConfig(input.env);
  const standalone = input.env.MATRIX_SELF_HOSTED === "1" || (config.isLocalDevelopment && !config.isProduction);
  return registerOperationHandler("growth.availability.get", async (principal, _request, context) => {
    const namedOwner = input.ownerIds.includes(principal.userId);
    const sessionOwner = namedOwner && (principal.source === "jwt" || principal.source === "platform-verified");
    // The App OS ingress verifies the shell origin for standalone owner calls.
    const standaloneOwner = standalone && (
      (namedOwner && principal.source === "configured-container")
      || (input.ownerIds.length === 0 && principal.source === "dev-default")
    );
    if (context.caller.kind !== "owner" || (!sessionOwner && !standaloneOwner)) return appOsFailure("denied");
    if (context.signal?.aborted || !await input.enabled()) return appOsFailure("unavailable");
    return { ok: true, result: { enabled: true, exportImports: false } };
  });
}
