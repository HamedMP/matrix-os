import { appOsFailure } from "@matrix-os/contracts/app-os";
import { registerOperationHandler, type OperationCaller } from "../../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../../request-principal.js";
import { BrainError } from "../errors.js";
import type { BrainFeatureGate } from "../flags.js";
import type { BrainEntityRepository } from "./repository.js";

export function registerBrainEntityOperations({ repository, ownerIds, flags }: {
  repository: BrainEntityRepository | null;
  ownerIds: readonly string[];
  flags: BrainFeatureGate;
}): () => void {
  const allowed = (principal: RequestPrincipal, caller: OperationCaller) => caller.kind === "owner"
    && principal.source !== "dev-default" && principal.source !== "api-token" && ownerIds.includes(principal.userId);
  const enabled = async () => await flags.isEnabled("studio_v2_brain") && await flags.isEnabled("brain_personal_apps");
  const stopList = registerOperationHandler("brain.entities.list", async (principal, input, { caller }) => {
    if (!allowed(principal, caller)) return appOsFailure("denied");
    if (!(await enabled())) return { ok: true, result: { state: "disabled" } };
    if (!repository) return appOsFailure("unavailable");
    const entities = await repository.list(principal.userId, input);
    return { ok: true, result: { state: "ready", entities } };
  });
  try {
    const stopDismiss = registerOperationHandler("brain.entities.dismiss", async (principal, { id, baseRevision }, { caller, signal }) => {
      if (!allowed(principal, caller)) return appOsFailure("denied");
      if (!repository || !(await enabled()) || signal?.aborted) return appOsFailure("unavailable");
      try {
        const entity = await repository.decide(principal.userId, id, "dismiss", baseRevision);
        return { ok: true, result: { entity } };
      } catch (error: unknown) {
        if (error instanceof BrainError && (error.code === "not_found" || error.code === "conflict")) return appOsFailure(error.code);
        throw error;
      }
    });
    return () => { stopDismiss(); stopList(); };
  } catch (error: unknown) {
    stopList();
    throw error;
  }
}
