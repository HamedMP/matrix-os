import type { Context } from "hono";
import type { UpgradeWebSocket, WSEvents } from "hono/ws";
import { WebSocketServer, type WebSocket } from "ws";

/**
 * An `upgradeWebSocket` whose sockets refuse a message above `maxPayload` bytes
 * (close code 1009) while it arrives, instead of buffering it. `ws` sets this
 * per server, so upgrades made through the returned function finish on a second
 * one. All other upgrades of the shared server keep its own limit.
 *
 * Any upgrade of the shared server that fails is forgotten. The adapter holds
 * each until the server reports its connection, which for a bad handshake or a
 * client that has left never comes.
 */
export function withMaxPayload(
  { wss, upgradeWebSocket }: { wss: WebSocketServer; upgradeWebSocket: UpgradeWebSocket }, maxPayload: number,
): UpgradeWebSocket {
  const limited = new WeakSet<object>();
  const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload });
  const handleUpgrade = wss.handleUpgrade.bind(wss);
  wss.handleUpgrade = (request, socket, head, done) => {
    let connected = false;
    const complete: typeof done = (client, incoming) => { connected = true; done(client, incoming); };
    if (limited.has(request)) server.handleUpgrade(request, socket, head, complete);
    else handleUpgrade(request, socket, head, complete);
    // Without `verifyClient`, `ws` has completed or refused it by now. The adapter
    // drops its entry and awaits this stand-in, which never settles: no handler runs.
    if (!connected) wss.emit("connection", { then() {} } as unknown as WebSocket, request);
  };
  return ((createEvents: (context: Context) => WSEvents | Promise<WSEvents>) => {
    const upgrade = upgradeWebSocket(createEvents);
    return ((context, next) => {
      // The Node request, which the shared server passes to `handleUpgrade`.
      const incoming = (context.env as { incoming?: object } | undefined)?.incoming;
      if (incoming) limited.add(incoming);
      return upgrade(context, next);
    }) as typeof upgrade;
  }) as UpgradeWebSocket;
}
