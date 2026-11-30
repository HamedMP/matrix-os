/**
 * Ask a remote employee still `provisioning` for its status over the relay (waking it) and apply the reply.
 * The hire route probes once; the reconciler probes every tick, so a computer unreachable at hire still becomes ready.
 */
import { EmployeeStatusMessageSchema, type FactoryRelayMessageOf } from "@matrix-os/contracts/factory";
import type { FactoryRelayResult } from "../relay/types.js";
import type { EmployeeRow } from "../store/repository.js";
import type { CoordinatorContext } from "./context.js";

export type ApplyEmployeeStatus = (message: FactoryRelayMessageOf<"employee.status">, origin: { slot: string }) => Promise<FactoryRelayResult>;

export async function requestEmployeeStatus(ctx: CoordinatorContext, row: EmployeeRow, apply: ApplyEmployeeStatus): Promise<EmployeeRow> {
  if (row.local || row.retired_at || row.status !== "provisioning") return row;
  const result = await ctx.relay.send(row.runtime_slot, { type: "employee.status.request", employeeId: row.id }, { wake: true });
  if (result.status >= 300) {
    ctx.log(`employee not reachable yet (${result.status})`);
    return row;
  }
  const reply = EmployeeStatusMessageSchema.safeParse(result.body);
  if (!reply.success || reply.data.employeeId !== row.id || reply.data.slot !== row.runtime_slot) {
    if (result.body !== undefined) ctx.log("employee sent an unexpected status reply");
    return row;
  }
  const applied = await apply(reply.data, { slot: row.runtime_slot });
  if (applied.status >= 300) ctx.log(`employee status not applied (${applied.status})`);
  return (await ctx.store.getEmployee(row.id)) ?? row;
}

const PROBE_CONCURRENCY = 4;
const PROBE_PAGE = 200;
/** Probe every remote employee still provisioning, page by page, a few at a time; one failure never stops the others. */
export async function probeProvisioningEmployees(ctx: CoordinatorContext, apply: ApplyEmployeeStatus): Promise<void> {
  for (let page = await ctx.store.listProvisioningEmployees("", PROBE_PAGE); page.length > 0;) {
    const queue = [...page];
    const worker = async () => {
      for (let row = queue.shift(); row; row = queue.shift()) await requestEmployeeStatus(ctx, row, apply).catch((error: unknown) => ctx.log("employee status probe failed", error));
    };
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, queue.length) }, worker));
    page = page.length < PROBE_PAGE ? [] : await ctx.store.listProvisioningEmployees(page[page.length - 1]!.id, PROBE_PAGE);
  }
}
