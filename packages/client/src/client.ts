import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import type { AppOsOutput } from "@matrix-os/contracts/app-os";
import { createConnectionMonitor, type ConnectionMonitor } from "./connection.js";
import { MatrixClientError } from "./errors.js";
import { createClientFlags, type ClientFlags } from "./flags.js";
import {
  buildNamespaces, callOperation, GATEWAY_CALL_NAMES, PLATFORM_CALL_NAMES,
  type GatewayCallName, type GatewayNamespaces, type PlatformNamespaces,
} from "./namespaces.js";
import type { CallOptions, ClientTransport } from "./transport.js";
import { createComputersNamespace, type ComputersNamespace } from "./computers.js";
import { createComputerDirectory, sseSubscribe, unavailableSubscribe, type ComputerClient, type SubscribeFn, type TerminalNamespace } from "./computer-client.js";
import { createTerminalSocket } from "./terminal-socket.js";
import { createTokensNamespace, type TokensNamespace } from "./tokens.js";
import { httpTransport, type ClientAuth } from "./transport-http.js";

/** What the host surface can do. Views read it and hide what is missing (spec 2773 decision 1). */
export interface ClientCapabilities {
  localTerminals: boolean;
  embeds: boolean;
  routedBrowser: boolean;
}
const NO_CAPABILITIES: ClientCapabilities = Object.freeze({ localTerminals: false, embeds: false, routedBrowser: false });

export interface MatrixClientOptions {
  /** The Matrix platform origin, for platform operations (computers, tokens). */
  platformUrl: string;
  auth: ClientAuth;
  /**
   * The computer this client talks to by default: `""` for the same-origin
   * gateway a renderer is served from. Omit for platform-only clients (CLI
   * before a computer is chosen).
   */
  gatewayUrl?: string;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  capabilities?: Partial<ClientCapabilities>;
  /** Injected transport, for bridge transports and tests. Overrides `gatewayUrl`. */
  gatewayTransport?: ClientTransport;
  /** Injected platform transport (tests). Defaults to `platformUrl` over HTTP. */
  platformTransport?: ClientTransport;
  /** The runtime slot of the computer at `gatewayUrl`, so `client.computer(localSlot)` needs no lookup. */
  localSlot?: string;
}

export type SystemDescription = AppOsOutput<"system.describe">;

export type MatrixClient = GatewayNamespaces & PlatformNamespaces & TerminalNamespace & {
  readonly capabilities: ClientCapabilities;
  readonly connection: ConnectionMonitor;
  readonly flags: ClientFlags;
  readonly computers: ComputersNamespace;
  /** Access-token administration and `tokens.activity` on this computer. */
  readonly tokens: TokensNamespace & GatewayNamespaces["tokens"];
  /** A computer by runtime slot: its namespaces, flags and connection (spec 2773 S1). */
  computer(slot: string): ComputerClient;
  describe(options?: CallOptions): Promise<SystemDescription>;
  call<N extends GatewayCallName>(name: N, input?: unknown, options?: CallOptions): Promise<AppOsOutput<N>>;
  /** A `subscribe` operation on this client's computer (spec 2773 S5). */
  subscribe: SubscribeFn;
  dispose(): void;
};

const unavailableTransport: ClientTransport = {
  async call() { throw new MatrixClientError("unavailable"); },
};

export function createMatrixClient(options: MatrixClientOptions): MatrixClient {
  const connection = createConnectionMonitor();
  const gateway = options.gatewayTransport ?? (options.gatewayUrl === undefined ? unavailableTransport : httpTransport({
    baseUrl: options.gatewayUrl, auth: options.auth, connection, ...(options.fetch ? { fetch: options.fetch } : {}),
  }));
  const describe = (callOptions?: CallOptions) => callOperation(gateway, "system.describe", {}, callOptions);
  const flags = createClientFlags(async () => (await describe()).flags as Partial<Record<StudioV2Flag, boolean>>);
  const namespaces = buildNamespaces(GATEWAY_CALL_NAMES, gateway);
  const platform = options.platformTransport ?? httpTransport({
    baseUrl: options.platformUrl, auth: options.auth, ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  buildNamespaces(PLATFORM_CALL_NAMES, platform, namespaces as Record<string, unknown>);
  const computers = createComputersNamespace(platform);
  const subscribe: SubscribeFn = options.gatewayUrl === undefined
    ? unavailableSubscribe
    : sseSubscribe(async () => options.gatewayUrl!, options.auth, connection, options.fetch);
  const terminalSocket = createTerminalSocket(options.gatewayUrl === undefined ? undefined : {
    base: async () => options.gatewayUrl!, auth: options.auth, WebSocket: options.WebSocket,
  });
  const computer = createComputerDirectory({
    platformUrl: options.platformUrl, auth: options.auth, computers, WebSocket: options.WebSocket, ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.localSlot && (options.gatewayTransport || options.gatewayUrl !== undefined)
      ? { local: { slot: options.localSlot, transport: gateway, connection, subscribe, terminalSocket } } : {}),
  });
  return Object.assign(namespaces, {
    capabilities: Object.freeze({ ...NO_CAPABILITIES, ...options.capabilities }),
    connection,
    flags,
    computers,
    computer,
    tokens: Object.assign((namespaces as Record<string, unknown>).tokens ?? {}, createTokensNamespace({ platform, platformUrl: options.platformUrl, auth: options.auth, ...(options.fetch ? { fetch: options.fetch } : {}) })),
    describe,
    subscribe,
    terminal: Object.assign(namespaces.terminal, { tab: { attach: terminalSocket.attach } }),
    call: <N extends GatewayCallName>(name: N, input?: unknown, callOptions?: CallOptions) =>
      callOperation(gateway, name, input, callOptions),
    dispose() { computer.dispose(); terminalSocket.dispose(); connection.dispose(); },
  }) as unknown as MatrixClient;
}
