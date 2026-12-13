import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { isAbsolute, join } from "node:path";
import { z } from "zod/v4";
import { connectHc } from "@matrix-os/herdr-core-client/client";
import { HerdrSessionIdSchema, HerdrSessionStatusSchema, HostedHerdrGroupIdSchema } from "@matrix-os/contracts/herdr-terminals";
import { SafeDisplayStringSchema } from "@matrix-os/contracts";
import { TerminalRuntimeError } from "./errors.js";

export const HostedHerdrSessionSchema = z.string().regex(/^(?!matrix(?:-|$))[a-z0-9][a-z0-9_-]{0,31}$/);
export const HerdrPhysicalBirthSchema = z.object({
  address: HerdrSessionIdSchema,
  created_ms: z.number().int().positive(),
  state: z.literal("live"),
});
export const HerdrPhysicalPaneSchema = HerdrPhysicalBirthSchema.extend({
  labels: z.object({
    "herdr.space": HostedHerdrGroupIdSchema,
    "herdr.tab": HostedHerdrGroupIdSchema,
    where: z.string().max(1_024).optional().catch(undefined),
  }),
  foreground: z.object({ name: SafeDisplayStringSchema }).nullish().catch(null),
  status_ms: z.number().int().positive().max(253402300799999).nullish().catch(null),
  status: z.object({
    state: HerdrSessionStatusSchema,
    app: z.string().max(64),
    title: SafeDisplayStringSchema.optional().catch(undefined),
  }).nullish().catch(null),
});
const CoreSchema = z.object({ core: z.object({ id: z.string().regex(/^[a-f0-9]{8,64}$/) }) });
export const HerdrCoreIdSchema = CoreSchema.shape.core.shape.id;
type Birth = z.infer<typeof HerdrPhysicalBirthSchema>;

export function requireHerdrBirth(value: unknown, expected: Pick<Birth, "address" | "created_ms">): void {
  const birth = HerdrPhysicalBirthSchema.safeParse(value);
  if (!birth.success || birth.data.address !== expected.address || birth.data.created_ms !== expected.created_ms) {
    throw new TerminalRuntimeError("not_found");
  }
}

export function createHostedHerdrSource(options: { runtimeDir: string; sessions: readonly string[]; uid: number }) {
  const sessions = new Set(options.sessions.filter((value) => HostedHerdrSessionSchema.safeParse(value).success).slice(0, 8));
  const parent = join(options.runtimeDir, "herdr-core");

  return async (session: string) => {
    if (!isAbsolute(options.runtimeDir) || !sessions.has(session)) throw new TerminalRuntimeError("not_found");
    const path = join(parent, `${session}.sock`);
    const endpoint = async () => {
      const [root, directory, socket] = await Promise.all([
        lstat(options.runtimeDir, { bigint: true }), lstat(parent, { bigint: true }), lstat(path, { bigint: true }),
      ]);
      for (const dir of [root, directory]) {
        if (!dir.isDirectory() || dir.uid !== BigInt(options.uid) || (dir.mode & 0o022n) !== 0n) {
          throw new TerminalRuntimeError("unavailable");
        }
      }
      if (!socket.isSocket() || socket.uid !== BigInt(options.uid)) throw new TerminalRuntimeError("unavailable");
      return [root.dev, root.ino, directory.dev, directory.ino, socket.dev, socket.ino, socket.ctimeNs].join(":");
    };
    const boundEndpoint = await endpoint();
    const core = await connectHc({ open: () => createConnection(path), expectedVersion: "0.1.23", timeoutMs: 1_500 });
    let closed = false;
    core.onDisconnect(() => { closed = true; });
    return {
      core,
      async verifyEndpoint() {
        if (closed || await endpoint() !== boundEndpoint || closed) throw new TerminalRuntimeError("unavailable");
      },
      async coreId() {
        return CoreSchema.parse(await core.call("server.status", {})).core.id;
      },
    };
  };
}
