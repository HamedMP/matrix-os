import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { GrowthPlatformClient } from "./platform-client.js";
import type { RunShareReviewFailure, RunShareReviewService } from "./run-share-routes.js";

const publicErrors = {
  invalid_request: "invalid_request",
  forbidden: "denied",
  capacity: "denied",
  conflict: "conflict",
  not_found: "not_found",
  unavailable: "unavailable",
} as const satisfies Record<RunShareReviewFailure, string>;

/** Public API ingress rejects delegated run bearers. Require a verified session again at dispatch. */
export function registerRunShareOperations(input: {
  ownerIds: readonly string[];
  enabled: () => Promise<boolean>;
  platform: GrowthPlatformClient | undefined;
  reviews: RunShareReviewService;
  log: (message: string) => void;
}): () => void {
  const { platform } = input;
  const list = platform?.listRunShares?.bind(platform);
  const revoke = platform?.revokeRunShare?.bind(platform);

  async function run(principal: RequestPrincipal, context: OperationContext, work: () => Promise<AppOsCallReply>): Promise<AppOsCallReply> {
    const session = principal.source === "jwt" || principal.source === "platform-verified";
    if (context.caller.kind !== "owner" || !session || !input.ownerIds.includes(principal.userId)) return appOsFailure("denied");
    try {
      if (context.signal?.aborted || !await input.enabled()) return appOsFailure("unavailable");
      return await work();
    } catch (error: unknown) {
      input.log("[growth] run share SDK operation failed: " + (error instanceof Error ? error.name : "unknown"));
      return appOsFailure("unavailable");
    }
  }

  const unregister = [
    registerOperationHandler("growth.runShares.preview", (principal, request, context) =>
      run(principal, context, async () => {
        const reply = await input.reviews.preview(request.runRef);
        return reply.ok ? reply : appOsFailure(publicErrors[reply.code]);
      })),
    registerOperationHandler("growth.runShares.publish", (principal, { runRef, reviewId, removeSteps = [], showName }, context) =>
      run(principal, context, async () => {
        const reply = await input.reviews.publish(runRef, { removeSteps, showName }, reviewId);
        return reply.ok ? reply : appOsFailure(publicErrors[reply.code]);
      })),
  ];
  if (list) {
    unregister.push(registerOperationHandler("growth.runShares.list", (principal, _request, context) =>
      run(principal, context, async () => ({ ok: true, result: await list(context.signal) }))));
  }
  if (revoke) {
    unregister.push(registerOperationHandler("growth.runShares.revoke", (principal, request, context) =>
      run(principal, context, async () => await revoke(request.id)
        ? { ok: true, result: { revoked: true } }
        : appOsFailure("not_found"))));
  }
  return () => { for (const stop of unregister) stop(); };
}
