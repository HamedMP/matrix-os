import type { AppOsOutput } from "@matrix-os/contracts/app-os";
import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import { createConnectionMonitor, type ConnectionMonitor } from "./connection.js";
import type { ComputersNamespace } from "./computers.js";
import { createClientFlags, type ClientFlags } from "./flags.js";
import { buildNamespaces, callOperation, GATEWAY_CALL_NAMES, type GatewayCallName, type GatewayNamespaces } from "./namespaces.js";
import type { CallOptions, ClientTransport } from "./transport.js";
import { httpTransport, type ClientAuth } from "./transport-http.js";

/** One computer: the gateway namespaces, its own flags and its own connection state (spec 2773 S1, S4). */
export type ComputerClient = GatewayNamespaces & {
  readonly slot: string;
  readonly connection: ConnectionMonitor;
  readonly flags: ClientFlags;
  describe(options?: CallOptions): Promise<AppOsOutput<"system.describe">>;
  call<N extends GatewayCallName>(name: N, input?: unknown, options?: CallOptions): Promise<AppOsOutput<N>>;
  dispose(): void;
};

export function createComputerClient(slot: string, transport: ClientTransport, connection: ConnectionMonitor): ComputerClient {
  const describe = (options?: CallOptions) => callOperation(transport, "system.describe", {}, options);
  const flags = createClientFlags(async () => (await describe()).flags as Partial<Record<StudioV2Flag, boolean>>);
  return Object.assign(buildNamespaces(GATEWAY_CALL_NAMES, transport), {
    slot, connection, flags, describe,
    call: <N extends GatewayCallName>(name: N, input?: unknown, options?: CallOptions) => callOperation(transport, name, input, options),
    dispose: () => connection.dispose(),
  }) as unknown as ComputerClient;
}

export const MAX_COMPUTER_CLIENTS = 64;

/**
 * Resolves `client.computer(slot)`. A computer's gateway is reached through
 * the platform's session routing at its `gatewayPath`; the path is looked up
 * once per slot. Clients are cached per slot (LRU, at most 64).
 */
export function createComputerDirectory(options: {
  platformUrl: string;
  auth: ClientAuth;
  fetch?: typeof fetch;
  computers: ComputersNamespace;
  /** The computer this renderer is served from, reached at `gatewayUrl` without a lookup. */
  local?: { slot: string; transport: ClientTransport; connection: ConnectionMonitor };
}) {
  const clients = new Map<string, ComputerClient>();
  function lazyTransport(slot: string, connection: ConnectionMonitor): ClientTransport {
    let resolved: Promise<ClientTransport> | null = null;
    return {
      async call(operation, input, callOptions) {
        resolved ??= options.computers.get(slot, callOptions).then((computer) => httpTransport({
          baseUrl: `${options.platformUrl.replace(/\/+$/, "")}${computer.gatewayPath}`, auth: options.auth, connection,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        }));
        try { return await (await resolved).call(operation, input, callOptions); }
        catch (error: unknown) {
          // A failed lookup is retried on the next call rather than cached.
          if (!(await resolved.then(() => true, () => false))) resolved = null;
          throw error;
        }
      },
    };
  }
  return (slot: string): ComputerClient => {
    const cached = clients.get(slot);
    if (cached) {
      clients.delete(slot);
      clients.set(slot, cached);
      return cached;
    }
    const client = options.local && options.local.slot === slot
      ? createComputerClient(slot, options.local.transport, options.local.connection)
      : (() => { const connection = createConnectionMonitor(); return createComputerClient(slot, lazyTransport(slot, connection), connection); })();
    if (clients.size >= MAX_COMPUTER_CLIENTS) {
      const [oldest, evicted] = clients.entries().next().value!;
      clients.delete(oldest);
      if (evicted !== client && !(options.local && options.local.slot === oldest)) evicted.dispose();
    }
    clients.set(slot, client);
    return client;
  };
}
