import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { join } from "node:path";
import { z } from "zod/v4";

const unavailable = () => new Error("Local computer unavailable");
const identitySchema = z.object({
  ownerId: z.string().min(1).max(200), machineId: z.uuid(), runtimeSlot: z.string().regex(/^owned-[0-9a-f]{8}$/),
  revision: z.number().int().positive(), connectionEpoch: z.number().int().nonnegative(),
  gatewayVersion: z.string().min(1).max(64),
});
export type LocalComputerIdentity = z.infer<typeof identitySchema>;
const bindingSchema = identitySchema.extend({ origin: z.string().max(32).refine(raw => {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(raw)) return false;
  return Number(raw.slice(raw.lastIndexOf(":") + 1)) <= 65535;
}) });
const envelope = z.object({ v: z.literal(1), ok: z.literal(true) });
const statusSchema = envelope.extend({ state: z.literal("ready") }).merge(bindingSchema);
const sessionSchema = envelope.extend({ binding: bindingSchema, token: z.string().min(1).max(2048).regex(/^[A-Za-z0-9._-]+$/),
  expiresAt: z.iso.datetime({offset: true}) });

function exchange(path: string, input: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({path});
    const chunks: Buffer[] = [];
    let size = 0;
    const fail = () => { reject(unavailable()); socket.destroy(); };
    const deadline = setTimeout(fail, 1500);
    socket.once("close", () => { clearTimeout(deadline); reject(unavailable()); });
    socket.on("error", fail);
    socket.once("connect", () => socket.write(JSON.stringify(input) + "\n"));
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 8192) { fail(); return; }
      chunks.push(chunk);
      if (!chunk.includes(10)) return;
      const line = Buffer.concat(chunks);
      if (line.indexOf(10) !== line.length - 1) { fail(); return; }
      try { resolve(JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(line))); }
      catch (error) {
        console.warn("[local-computer] Invalid socket response", error instanceof Error ? error.name : "UnknownError");
        reject(unavailable());
      } finally { socket.destroy(); }
    });
  });
}

/** Main-process only. The daemon owns the endpoint and atomically matches the session to its epoch. */
export function createLocalComputerSocket(home: string) {
  const config = join(home, ".config");
  const directory = join(config, "matrix-node");
  const path = join(directory, "computer.sock");
  let pending = 0;
  async function send(input: object) {
    if (!process.getuid || pending >= 8) throw unavailable();
    pending++;
    try {
      const uid = process.getuid();
      const [parent, dir, file] = await Promise.all([lstat(config), lstat(directory), lstat(path)]);
      if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022) !== 0 ||
          !dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o777) !== 0o700 ||
          !file.isSocket() || file.uid !== uid || (file.mode & 0o777) !== 0o600) throw unavailable();
      return await exchange(path, input);
    } finally { pending--; }
  }
  return {
    async status(ownerId: string): Promise<LocalComputerIdentity | null> {
      try {
        const reply = statusSchema.safeParse(await send({ v: 1, op: "status" }));
        return reply.success && reply.data.ownerId === ownerId ? identitySchema.parse(reply.data) : null;
      } catch (error) {
        if (error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw unavailable();
      }
    },
    async session(expected: LocalComputerIdentity) {
      const {ownerId, machineId, runtimeSlot, connectionEpoch} = expected;
      const reply = sessionSchema.safeParse(await send({ v: 1, op: "session", expect: {ownerId, machineId, runtimeSlot, connectionEpoch} }));
      if (!reply.success) throw unavailable();
      const {binding, expiresAt, token} = reply.data;
      const remaining = Date.parse(expiresAt) - Date.now();
      if (binding.ownerId !== ownerId || binding.machineId !== machineId || binding.runtimeSlot !== runtimeSlot ||
          binding.connectionEpoch !== connectionEpoch || binding.revision !== expected.revision ||
          binding.gatewayVersion !== expected.gatewayVersion || remaining <= 0 || remaining > 600_000) throw unavailable();
      return { origin: binding.origin, token, expiresAt };
    },
  };
}
