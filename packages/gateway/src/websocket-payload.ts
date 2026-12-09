import type { Context } from "hono";
import type { UpgradeWebSocket, WSEvents } from "hono/ws";
import { WebSocketServer } from "ws";

/**
 * An `upgradeWebSocket` whose sockets refuse a message above `maxPayload` bytes
 * (close code 1009) while it arrives, instead of buffering it. `ws` sets this
 * per server, so upgrades made through the returned function finish on a second
 * one. All other upgrades of the shared server keep its own limit.
 */
export function withMaxPayload(
  { wss, upgradeWebSocket }: { wss: WebSocketServer; upgradeWebSocket: UpgradeWebSocket }, maxPayload: number,
): UpgradeWebSocket {
  const limited = new WeakSet<object>();
  const server = new WebSocketServer({ noServer: true, clientTracking: false, maxPayload });
  const handleUpgrade = wss.handleUpgrade.bind(wss);
  wss.handleUpgrade = (request, socket, head, done) => {
    if (limited.has(request)) server.handleUpgrade(request, socket, head, done);
    else handleUpgrade(request, socket, head, done);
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
