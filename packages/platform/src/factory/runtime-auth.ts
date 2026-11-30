/**
 * Runtime-token authentication for platform factory routes (spec 2730 "Auth
 * matrix"). A gateway sends `authorization: Bearer <token>`,
 * `x-matrix-machine-id` and `x-matrix-runtime-slot`. A factory computer must
 * present its per-machine factory runtime token; the customer main computer
 * may present its per-machine factory token, or the handle token it already
 * holds while no other computer shares its handle (a preview or additional
 * computer holds the same token). Every other computer is refused. Route
 * scope is checked by the caller with `assertFactoryScope`.
 */
import { FACTORY_RUNTIME_HEADERS } from "@matrix-os/contracts/factory";
import { MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import type { Context } from "hono";
import type { PlatformDB } from "../db.js";
import {
  buildPlatformFactoryRuntimeToken,
  buildPlatformVerificationToken,
  timingSafeTokenEquals,
} from "../platform-token.js";
import { getFactoryMachineById, handleTokenIsShared, type FactoryMachineRow } from "./database.js";
import { assertFactoryScope, factoryComputerRole, type FactoryScopeRoute } from "./isolation.js";

const MACHINE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export type FactoryRuntimeAuthResult =
  | { ok: true; machine: FactoryMachineRow; role: "coordinator" | "employee" }
  | { ok: false; status: 400 | 401 | 403; code: "invalid_request" | "forbidden" };

export async function authenticateFactoryRuntime(input: {
  db: PlatformDB;
  platformSecret: string;
  authorization: string | undefined;
  machineId: string | undefined;
  runtimeSlot: string | undefined;
  route: FactoryScopeRoute;
}): Promise<FactoryRuntimeAuthResult> {
  const machineId = input.machineId?.trim();
  const slot = MatrixComputerRuntimeSlotSchema.safeParse(input.runtimeSlot?.trim());
  if (!machineId || !MACHINE_ID_PATTERN.test(machineId) || !slot.success) {
    return { ok: false, status: 400, code: "invalid_request" };
  }
  const match = /^Bearer ([^\s]{16,512})$/.exec(input.authorization ?? "");
  if (!match) return { ok: false, status: 401, code: "forbidden" };
  const token = match[1];
  const machine = await getFactoryMachineById(input.db, machineId);
  if (!machine || machine.runtimeSlot !== slot.data || machine.activationState !== "authorized") {
    return { ok: false, status: 401, code: "forbidden" };
  }
  const role = factoryComputerRole(machine);
  const perMachine = buildPlatformFactoryRuntimeToken(machine, input.platformSecret, machine.runtimeTokenEpoch);
  // The handle token proves the main computer only while no other computer shares the handle.
  const valid = timingSafeTokenEquals(token, perMachine)
    || (role === "coordinator" && timingSafeTokenEquals(token, buildPlatformVerificationToken(machine.handle, input.platformSecret))
      && !(await handleTokenIsShared(input.db, machine.handle, machine.machineId)));
  if (!valid) return { ok: false, status: 401, code: "forbidden" };
  if (!role || !assertFactoryScope(input.route, machine)) return { ok: false, status: 403, code: "forbidden" };
  return { ok: true, machine, role };
}

/** Reads the runtime headers from a Hono request. */
export function factoryRuntimeHeaders(c: Context): { authorization: string | undefined; machineId: string | undefined; runtimeSlot: string | undefined } {
  return {
    authorization: c.req.header("authorization"),
    machineId: c.req.header(FACTORY_RUNTIME_HEADERS.machineId),
    runtimeSlot: c.req.header(FACTORY_RUNTIME_HEADERS.runtimeSlot),
  };
}
