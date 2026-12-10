import {
  MAX_CONNECTED_INTEGRATIONS, isValidServiceId, parseConnectedIntegrations, type ConnectedIntegration,
} from "@matrix-os/contracts";
import { z } from "zod/v4";

export interface GatewayIntegrationInventoryTransport {
  get(path: string, options: { signal: AbortSignal; maxBytes: number }): Promise<unknown>;
}

const MAX_INTEGRATIONS_BYTES = 256 * 1024;
const rows = z.array(z.unknown());
const reply = z.union([rows, z.object({ connections: rows }).transform(payload => payload.connections)]);
const activeAccount = z.object({ status: z.literal("active") });

/** Read the Settings integration inventory using the host's authenticated gateway transport. */
export async function listActiveGatewayIntegrations(
  transport: GatewayIntegrationInventoryTransport, signal: AbortSignal,
): Promise<ConnectedIntegration[]> {
  const payload = await transport.get("/api/integrations", { signal, maxBytes: MAX_INTEGRATIONS_BYTES });
  const active = reply.parse(payload).slice(0, MAX_CONNECTED_INTEGRATIONS)
    .filter(row => activeAccount.safeParse(row).success);
  return parseConnectedIntegrations(active).filter(row => isValidServiceId(row.service));
}
