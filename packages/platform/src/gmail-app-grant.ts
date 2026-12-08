import { createHmac } from "node:crypto";
import type { Context } from "hono";
import { getContainer, getUserMachine, type PlatformDB } from "./db.js";
import { runtimeHostChannel, type RuntimeHostChannelOptions } from "./substrates/runtime-host-channel.js";

const grantPath = "/api/internal/gmail-app-grant";
const timeoutMs = 3_000;

export type CheckGmailAppGrant = (c: Context, input: { ownerId: string; appId: string; action: string },
  signal: AbortSignal) => Promise<boolean>;

/** Re-read app authorization on the authenticated source runtime. The
 * provider receiver never substitutes a platform profile for a local grant. */
export function createGmailAppGrantCheck(options: Omit<RuntimeHostChannelOptions, "substrates"> & {
  db: PlatformDB;
  getSubstrates: () => RuntimeHostChannelOptions["substrates"];
}): CheckGmailAppGrant {
  return async (c, input, signal) => {
    const handle: unknown = c.get("internalContainerHandle");
    const machineId: unknown = c.get("internalContainerMachineId");
    const token: unknown = c.get("internalRuntimeToken");
    if (typeof handle !== "string" || typeof machineId !== "string" || typeof token !== "string"
      || c.get("internalSignedOwnerDelegation") !== true || c.get("internalContainerPersonalOwner") !== input.ownerId) return false;
    // The source runtime's ingress can also inject its machine bearer for
    // ordinary traffic. A dedicated proof binds this platform call to the grant.
    const issuedAt = Date.now();
    const proof = createHmac("sha256", token).update(JSON.stringify([
      "matrix-gmail-app-grant:v1", input.ownerId, input.appId, input.action, issuedAt,
    ])).digest("hex");
    const body = JSON.stringify({ ...input, issuedAt, proof });
    if (machineId === `legacy:${handle}`) {
      const container = await getContainer(options.db, handle);
      if (container?.status !== "running" || container.clerkUserId !== input.ownerId
        || !Number.isInteger(container.port) || container.port < 1 || container.port > 65535) return false;
      const response = await (options.fetchImpl ?? fetch)(`http://127.0.0.1:${container.port}${grantPath}`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), redirect: "error",
      });
      await response.body?.cancel();
      return response.status === 204;
    }

    const machine = await getUserMachine(options.db, machineId);
    if (machine?.handle !== handle || machine.clerkUserId !== input.ownerId || machine.deletedAt || machine.status !== "running") return false;
    const send = runtimeHostChannel({ ...options, substrates: options.getSubstrates() }, machine, token);
    if (!send) return false;
    const result = await send({ path: grantPath, method: "POST", body, signal, timeoutMs });
    if (result.asleep) return false;
    await result.response.body?.cancel();
    return result.response.status === 204;
  };
}
