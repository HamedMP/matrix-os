import type { AppOsOutput } from "@matrix-os/contracts/app-os";
import type { StudioV2Flag } from "@matrix-os/contracts/public-api";
import { createConnectionMonitor, type ConnectionMonitor } from "./connection.js";
import type { ComputersNamespace } from "./computers.js";
import { createClientFlags, type ClientFlags } from "./flags.js";
import { buildNamespaces, callOperation, GATEWAY_CALL_NAMES, type GatewayCallName, type GatewayNamespaces } from "./namespaces.js";
import type { CallOptions, ClientTransport } from "./transport.js";
import {
  isPublicSseStreamName, PUBLIC_SSE_STREAMS, type PublicSseEvent, type PublicSseInput, type PublicSseStreamName, type StreamCursor,
} from "@matrix-os/contracts/public-api";
import { MatrixClientError } from "./errors.js";
import { createTerminalSocket, type TerminalAttach, type TerminalSocket } from "./terminal-socket.js";
import { sseConnector } from "./stream-sse.js";
import { subscribeWithResume, type Subscription } from "./subscribe.js";

export interface SubscribeHandlers<E> {
  /** Resume point, usually the cursor your snapshot returned. */
  after?: StreamCursor;
  onEvent(event: E, frame: { seq: number; cursor: StreamCursor }): void;
  /** Refetch your snapshot after a gap; resolve with its cursor. */
  resync(): Promise<StreamCursor | undefined>;
  /** The stream was refused for good (unauthorized, denied, not found). */
  onError?(code: "unauthorized" | "denied" | "not_found"): void;
  /** Without `after`: the stream head is known; refetch a snapshot read before subscribing. */
  onLive?(): void;
}
export type SubscribeFn = <N extends PublicSseStreamName>(
  operation: N, options: PublicSseInput<N> & SubscribeHandlers<PublicSseEvent<N>>,
) => Subscription;
import { httpTransport, type ClientAuth } from "./transport-http.js";

/** One computer: the gateway namespaces, its own flags and its own connection state (spec 2773 S1, S4). */
export type TerminalNamespace = { readonly terminal: GatewayNamespaces["terminal"] & { tab: { attach: TerminalAttach } } };

export type ComputerClient = GatewayNamespaces & TerminalNamespace & {
  readonly slot: string;
  readonly connection: ConnectionMonitor;
  readonly flags: ClientFlags;
  describe(options?: CallOptions): Promise<AppOsOutput<"system.describe">>;
  call<N extends GatewayCallName>(name: N, input?: unknown, options?: CallOptions): Promise<AppOsOutput<N>>;
  /**
   * Resumes from a cursor and refetches the snapshot on a gap (spec 2773 S5).
   * For `views.events`, use the cursor from `views.list()` for `after` and return
   * the fresh list's cursor from `resync`.
   */
  subscribe: SubscribeFn;
  dispose(): void;
};

export function createComputerClient(
  slot: string, transport: ClientTransport, connection: ConnectionMonitor,
  subscribe: SubscribeFn = resyncWithoutStream, terminalSocket: TerminalSocket = createTerminalSocket(),
): ComputerClient {
  const describe = (options?: CallOptions) => callOperation(transport, "system.describe", {}, options);
  const flags = createClientFlags(async () => (await describe()).flags as Partial<Record<StudioV2Flag, boolean>>);
  const namespaces = buildNamespaces(GATEWAY_CALL_NAMES, transport);
  return Object.assign(namespaces, {
    slot, connection, flags, describe, subscribe,
    terminal: Object.assign(namespaces.terminal, { tab: { attach: terminalSocket.attach } }),
    call: <N extends GatewayCallName>(name: N, input?: unknown, options?: CallOptions) => callOperation(transport, name, input, options),
    dispose() { terminalSocket.dispose(); connection.dispose(); },
  }) as unknown as ComputerClient;
}

export const MAX_COMPUTER_CLIENTS = 64;

function parseSubscribeInput<N extends PublicSseStreamName>(operation: N, input: unknown) {
  if (!isPublicSseStreamName(operation)) throw new MatrixClientError("not_found");
  const parsed = PUBLIC_SSE_STREAMS[operation].input.safeParse(input);
  if (!parsed.success) throw new MatrixClientError("invalid_request");
  return parsed.data;
}

export const unavailableSubscribe: SubscribeFn = (operation, { onEvent, resync, onError, onLive: _onLive, ...input }) => {
  const { after } = parseSubscribeInput(operation, input);
  return { cursor: () => after, close: () => undefined };
};

const resyncWithoutStream: SubscribeFn = (operation, options) => {
  const sub = unavailableSubscribe(operation, options);
  void options.resync().catch((error: unknown) => console.warn("[matrix-client] resync failed", error instanceof Error ? error.name : "UnknownError"));
  return sub;
};

/** Subscriptions over SSE against one gateway base URL. */
export function sseSubscribe(base: () => Promise<string>, auth: ClientAuth, connection: ConnectionMonitor, fetcher?: typeof fetch): SubscribeFn {
  return <N extends PublicSseStreamName>(
    operation: N,
    { onEvent, resync, onError, onLive, ...input }: PublicSseInput<N> & SubscribeHandlers<PublicSseEvent<N>>,
  ) => {
    const { after, ...filters } = parseSubscribeInput(operation, input);
    let connector: ReturnType<typeof sseConnector<PublicSseEvent<N>>> | null = null;
    return subscribeWithResume({
      ...(after !== undefined ? { after } : {}),
      // Filters use the same per-owner cursor as the whole stream and can skip sequences.
      sparse: Object.values(filters).some((value) => value !== undefined),
      onEvent, resync, connection,
      ...(onError ? { onError } : {}),
      ...(onLive ? { onLive } : {}),
      connect: (cursor, streamHandlers) => {
        let inner: { close(): void } | null = null;
        let closed = false;
        void base().then((baseUrl) => {
          if (closed) return;
          connector ??= sseConnector({ baseUrl, operation, input: filters, auth, connection, ...(fetcher ? { fetch: fetcher } : {}) });
          inner = connector(cursor, streamHandlers);
        }, () => streamHandlers.onClose());
        return { close: () => { closed = true; inner?.close(); } };
      },
    });
  };
}

/**
 * Resolves `client.computer(slot)`. A computer's gateway is reached through
 * the platform's session routing at its `gatewayPath`; the path is looked up
 * once per slot. Clients are cached per slot (LRU, at most 64).
 */
export function createComputerDirectory(options: {
  platformUrl: string;
  auth: ClientAuth;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  computers: ComputersNamespace;
  /** The computer this renderer is served from, reached at `gatewayUrl` without a lookup. */
  local?: { slot: string; transport: ClientTransport; connection: ConnectionMonitor; subscribe?: SubscribeFn; terminalSocket?: TerminalSocket };
}) {
  const clients = new Map<string, ComputerClient>();
  let disposed = false;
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
  function computer(slot: string): ComputerClient {
    if (disposed) throw new MatrixClientError("unavailable");
    const cached = clients.get(slot);
    if (cached) {
      clients.delete(slot);
      clients.set(slot, cached);
      return cached;
    }
    const client = options.local && options.local.slot === slot
      ? createComputerClient(slot, options.local.transport, options.local.connection, options.local.subscribe, options.local.terminalSocket)
      : (() => {
        const connection = createConnectionMonitor();
        const base = () => options.computers.get(slot).then((computer) => `${options.platformUrl.replace(/\/+$/, "")}${computer.gatewayPath}`);
        const terminal = createTerminalSocket({ base, auth: options.auth, WebSocket: options.WebSocket });
        return createComputerClient(slot, lazyTransport(slot, connection), connection, sseSubscribe(base, options.auth, connection, options.fetch), terminal);
      })();
    if (clients.size >= MAX_COMPUTER_CLIENTS) {
      const [oldest, evicted] = clients.entries().next().value!;
      clients.delete(oldest);
      if (evicted !== client && !(options.local && options.local.slot === oldest)) evicted.dispose();
    }
    clients.set(slot, client);
    return client;
  }
  return Object.assign(computer, {
    dispose() {
      disposed = true;
      for (const client of clients.values()) client.dispose();
      clients.clear();
    },
  });
}
