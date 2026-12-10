import { WORKSPACE_HOST_PATH, OwnedWorkspaceHostResponseSchema } from "@matrix-os/contracts";
import { ComputeNodeAgentVersionSchema, ComputeNodeDisplayNameSchema, ComputeNodeIdSchema } from "@matrix-os/contracts/compute-nodes";
import { z } from "zod/v4";
import type { ApiClient } from "../../lib/api";

const nodes = z.object({ nodes: z.array(z.object({
  id: ComputeNodeIdSchema, displayName: ComputeNodeDisplayNameSchema, agentVersion: ComputeNodeAgentVersionSchema,
})).max(256) });

/** Owner inventory describes observations. Only the Desktop updater reports installation progress here. */
export async function readUpdateInventory(api: ApiClient, signal: AbortSignal) {
  const account = api.forRuntime("primary");
  const opts = { signal, omitErrorBody: true, retainSessionOnReadDenial: true, timeoutMs: 10000, maxBytes: 512 * 1024 };
  const [host, paired] = await Promise.allSettled([
    account.get(WORKSPACE_HOST_PATH, { ...opts, maxBytes: 4096 }).then(value => OwnedWorkspaceHostResponseSchema.parse(value).host),
    account.get("/api/auth/compute-nodes", opts).then(value => nodes.parse(value).nodes),
  ]);
  return {
    host: host.status === "fulfilled" ? host.value : undefined,
    nodes: paired.status === "fulfilled" ? paired.value : undefined,
  };
}
