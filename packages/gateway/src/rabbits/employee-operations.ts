import { appOsFailure, type AppOsCallReply } from "@matrix-os/contracts/app-os";
import { RABBIT_LIST_DEFAULT } from "@matrix-os/contracts/rabbits";
import { CollaborationAuthorizationError } from "../collaboration/authority-error.js";
import type { OrganizationPrecondition } from "../collaboration/organization-precondition.js";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import type { OsViewStateRepository } from "../os-view-state/repository.js";
import type { EmployeeComputerService } from "../work-computers/employee-service.js";
import { RabbitError } from "./errors.js";
import type { RabbitProfileService } from "./profile-service.js";
import type { RabbitService } from "./service.js";

/** Recheck the selected organization for every list and direct profile read. */
export function registerRabbitEmployeeReads(options: {
  membership: Pick<OrganizationPrecondition, "require">;
  ready(): Promise<boolean>;
  rabbits: RabbitService;
  profiles: RabbitProfileService;
  computers: EmployeeComputerService;
  destination?: { ownerIds: readonly string[]; runtimeSlot: string; machineId: string; name?: string; control: boolean; desktop: Pick<OsViewStateRepository, "getOrCreate"> };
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
      if (error instanceof RabbitError) {
        if (error.code === "forbidden") return appOsFailure("denied");
        if (error.code === "not_found" || error.code === "invalid_request" || error.code === "conflict") return appOsFailure(error.code);
      }
      console.warn("[rabbits] organization employee read failed", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  }

  const releases: Array<() => void> = [];
  const release = () => { for (const stop of releases.splice(0)) stop(); };
  const { computers } = options;
  try {
    releases.push(registerOperationHandler("rabbits.employees.assign", (p, i, c) => read(p,c,i.organizationId, () => computers.assign(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.list", (p, i, c) =>
      read(p, c, i.organizationId, () => options.rabbits.listOrganizationEmployees(i.organizationId, { limit: i.limit ?? RABBIT_LIST_DEFAULT, cursor: i.cursor }))));
    releases.push(registerOperationHandler("rabbits.employees.profile", (p, i, c) =>
      read(p, c, i.organizationId, async () => ({ profile: await options.profiles.organizationEmployeeProfile(i.organizationId, i.rabbitId) }))));
    releases.push(registerOperationHandler("rabbits.employees.computer.resolve", (p, i, c) => read(p,c,i.organizationId, () => computers.resolve(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.computer.quote", (p, i, c) => read(p,c,i.organizationId, () => computers.quote(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.computer.approve", (p, i, c) => read(p,c,i.organizationId, () => computers.approve(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.desktop.watch", (p, i, c) => read(p,c,i.organizationId, () => computers.watch(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.desktop.takeControl", (p, i, c) => read(p,c,i.organizationId, () => computers.takeControl(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.desktop.leave", (p, i, c) => read(p,c,i.organizationId, () => computers.leave(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.desktop.move", (p, i, c) => read(p,c,i.organizationId, () => computers.move(p.userId,i))));
    releases.push(registerOperationHandler("rabbits.employees.desktop.read", (p, i, c) => read(p,c,i.organizationId, async () => {
      const dest = options.destination;
      if (!dest || p.userId !== i.ownerId || !dest.ownerIds.includes(i.ownerId) || (i.machineId && i.machineId !== dest.machineId) || i.computerId.replace(/^computer:/, "") !== dest.runtimeSlot) throw new RabbitError("not_found");
      const { document, revision } = await dest.desktop.getOrCreate(p.userId);
      return { computerId: i.computerId, machineId: dest.machineId, name: dest.name, revision, ...document.desktop, apps: document.apps, canControl: dest.control };
    })));
    return release;
  } catch (error: unknown) {
    release();
    throw error;
  }
}
