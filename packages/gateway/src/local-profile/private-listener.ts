import { once } from "node:events";
import { chmod, lstat, realpath } from "node:fs/promises";
import { createServer, type IncomingMessage, type RequestListener } from "node:http";
import type { Socket } from "node:net";
import { isAbsolute, join } from "node:path";

const invalidSocket = () => new Error("Private gateway socket is unavailable");

async function assertPrivateDirectory(directory: string, uid: number): Promise<void> {
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700) throw invalidSocket();
}

/** POSIX transport for the local-profile entry. The supervisor owns the lock and stale socket cleanup. */
export function createPrivateGatewayListener(handleRequest: RequestListener) {
  const server = createServer(handleRequest);
  const accepted = new WeakSet<Socket>();
  let privatePath: string | null = null;
  server.on("connection", (connection) => {
    if (privatePath !== null && server.address() === privatePath) accepted.add(connection);
  });
  server.on("close", () => { privatePath = null; });

  return {
    server,
    isPrivateRequest: (request: IncomingMessage) => accepted.has(request.socket),
    async listen(home: string, socketPath: string): Promise<void> {
      const uid = process.getuid?.();
      const run = join(home, "run");
      const maxPathBytes = process.platform === "darwin" ? 103 : 107;
      if (uid === undefined || !isAbsolute(home) || socketPath !== join(run, "gateway.sock") ||
        socketPath.includes("\0") || Buffer.byteLength(socketPath) > maxPathBytes || await realpath(home) !== home) {
        throw invalidSocket();
      }
      await assertPrivateDirectory(home, uid);
      await assertPrivateDirectory(run, uid);
      server.listen(socketPath);
      await once(server, "listening");
      try {
        await chmod(socketPath, 0o600);
        privatePath = socketPath;
      } catch (error: unknown) {
        server.close();
        server.closeAllConnections();
        throw error;
      }
    },
  };
}
