import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";

const socketName = "computer.sock";
const maxReplyBytes = 4096;

export async function hasLiveNodeBinding(
  config: string,
  platform: "linux" | "darwin",
  owner: string,
  nodeId: string,
  signal: AbortSignal,
) {
  const uid = process.geteuid?.();
  const capacity = platform === "darwin" ? 104 : 108;
  // Match Matrix Node's per-profile shortening for Unix socket paths.
  const digest = createHash("sha256").update(config).digest("hex").slice(0, 32);
  const dir = Buffer.byteLength(join(config, socketName)) < capacity ? config : `/tmp/matrix-node-${uid}-${digest}`;
  const path = join(dir, socketName);
  const [directory, entry] = await Promise.all([lstat(dir), lstat(path)]);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) !== 0 ||
      !entry.isSocket() || entry.uid !== uid || (entry.mode & 0o077) !== 0) return false;

  const socket = createConnection({ path, signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]) });
  try {
    socket.write('{"v":1,"op":"status"}\n');
    let reply = Buffer.alloc(0);
    for await (const chunk of socket as AsyncIterable<Buffer>) {
      const newline = chunk.indexOf(0x0a);
      const bytes = newline === -1 ? chunk.length : newline;
      if (reply.length + bytes > maxReplyBytes) return false;
      reply = Buffer.concat([reply, chunk.subarray(0, bytes)]);
      if (newline === -1) continue;

      const status: unknown = JSON.parse(reply.toString("utf8"));
      if (!status || typeof status !== "object" || !("v" in status) || status.v !== 1 ||
          !("ok" in status) || status.ok !== true || !("state" in status) || typeof status.state !== "string" ||
          !("ownerId" in status) || status.ownerId !== owner ||
          !("machineId" in status) || status.machineId !== nodeId) return false;
      // The daemon may remove its socket while shutting down. Require the
      // checked entry to still be the same socket after we read the reply.
      const current = await lstat(path);
      return current.dev === entry.dev && current.ino === entry.ino && current.uid === uid;
    }
    return false;
  } finally {
    socket.destroy();
  }
}
