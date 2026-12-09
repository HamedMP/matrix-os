import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { RABBIT_LIST_DEFAULT } from "@matrix-os/contracts/rabbits";
import { CollaborationAuthorizationError } from "../collaboration/authority-error.js";
import type { OrganizationPrecondition } from "../collaboration/organization-precondition.js";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { RabbitError } from "./errors.js";
import type { RabbitProfileService } from "./profile-service.js";
import type { RabbitService } from "./service.js";

/** Recheck the selected organization for every list and direct profile read. */
export function registerRabbitEmployeeReads(options: {
  membership: Pick<OrganizationPrecondition, "require">;
  ready(): Promise<boolean>;
  rabbits: RabbitService;
  profiles: RabbitProfileService;
}): () => void {
  async function read(
    principal: RequestPrincipal, context: OperationContext, organizationId: string, query: () => Promise<unknown>,
  ): Promise<AppOsCallReply> {
    try {
      if (context.caller.kind !== "owner" || (principal.source !== "jwt" && principal.source !== "platform-verified")) {
        return appOsFailure("denied");
      }
      if (!(await context.isEnabled("studio_v2_rabbits")) || context.signal?.aborted) return appOsFailure("unavailable");
      const membership = { actorId: principal.userId, organizationId };
      await options.membership.require(membership);
      if (!await options.ready() || context.signal?.aborted) return appOsFailure("unavailable");
      const result = await query();
      // Discard the result if membership evidence was evicted or expired while loading it.
      await options.membership.require(membership);
      return context.signal?.aborted ? appOsFailure("unavailable") : { ok: true, result };
    } catch (error: unknown) {
      if (error instanceof CollaborationAuthorizationError) {
        return appOsFailure(error.code === "not_found" ? "not_found" : "unavailable");
      }
      if (error instanceof RabbitError && (error.code === "not_found" || error.code === "invalid_request")) {
        return appOsFailure(error.code);
      }
      console.warn("[rabbits] organization employee read failed", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  const releaseList = registerOperationHandler("rabbits.employees.list", (principal, input, context) =>
    read(principal, context, input.organizationId, () => options.rabbits.listOrganizationEmployees(input.organizationId, {
      limit: input.limit ?? RABBIT_LIST_DEFAULT, cursor: input.cursor,
    })));
  try {
    const releaseProfile = registerOperationHandler("rabbits.employees.profile", (principal, input, context) =>
      read(principal, context, input.organizationId, async () => ({
        profile: await options.profiles.organizationEmployeeProfile(input.organizationId, input.rabbitId),
      })));
    return () => { releaseList(); releaseProfile(); };
  } catch (error: unknown) {
    releaseList();
    throw error;
  }
}
