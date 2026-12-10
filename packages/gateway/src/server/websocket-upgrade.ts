import type { Duplex } from "node:stream";
import type { ServerType } from "@hono/node-server";

export function attachGatewayWebSockets(
  server: ServerType,
  injectWebSocket: (server: ServerType) => void,
): void {
  let reportedReset = false;
  // Node has removed its HTTP error listener. The adapter awaits the route
  // before ws can take ownership of errors on the upgraded socket.
  server.prependListener("upgrade", (_request: unknown, socket: Duplex) => {
    const handleReset = (error: NodeJS.ErrnoException) => {
      if (socket.listenerCount("error") > 1) return;
      if (error.code !== "ECONNRESET" || error.syscall !== "read") throw error;

      socket.destroy();
      if (!reportedReset) {
        reportedReset = true;
        console.warn("[gateway/websocket-upgrade] Client reset while the upgrade was pending");
      }
    };
    socket.on("error", handleReset);
    socket.once("close", () => socket.off("error", handleReset));
  });
  injectWebSocket(server);
}
