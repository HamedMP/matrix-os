import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod/v4";
import { SafeDisplayStringSchema, TerminalRefSchema, TerminalTabSchema } from "@matrix-os/contracts";
import { HerdrSessionIdSchema, HerdrSessionStatusSchema, HostedHerdrGroupIdSchema } from "@matrix-os/contracts/herdr-terminals";
import { HerdrCoreIdSchema, HostedHerdrSessionSchema } from "./hosted-herdr-source.js";
import { TerminalRuntimeStorageError } from "./errors.js";
import { writeTextAtomic } from "./workspace-store.js";

export const HostedHerdrAuthoritySchema = z.strictObject({
  ownerId: z.string().min(1).max(256),
  runtimeId: z.string().min(1).max(256),
});
export type HostedHerdrAuthority = z.infer<typeof HostedHerdrAuthoritySchema>;

const HostedHerdrPaneRefSchema = z.strictObject({
  session: HostedHerdrSessionSchema,
  address: HerdrSessionIdSchema,
  createdAtMs: z.number().int().positive(),
});

export const HostedHerdrAdmitSchema = HostedHerdrPaneRefSchema.extend({ proof: z.string().regex(/^[a-f0-9]{64}$/) });
export const HostedHerdrIdentitySchema = z.strictObject({
  ref: TerminalRefSchema,
  incarnation: TerminalTabSchema.shape.incarnation.unwrap(),
});

const NamedGroup = z.strictObject({ id: HostedHerdrGroupIdSchema, name: SafeDisplayStringSchema.nullable() });
export const HostedHerdrCandidateSchema = HostedHerdrAdmitSchema.extend({ space: NamedGroup, tab: NamedGroup });
export type HostedHerdrCandidate = z.infer<typeof HostedHerdrCandidateSchema>;
export const HostedHerdrRowSchema = HostedHerdrIdentitySchema.extend({
  admittedAt: z.iso.datetime(),
  session: HostedHerdrSessionSchema,
  address: HerdrSessionIdSchema,
  space: NamedGroup,
  tab: NamedGroup,
  foreground: z.strictObject({
    name: SafeDisplayStringSchema,
    agent: z.enum(["claude", "codex", "hermes", "opencode", "pi", "antigravity"]).optional(),
  }).optional(),
  agentSessionTitle: SafeDisplayStringSchema.optional(),
  agentStatus: HerdrSessionStatusSchema.optional(),
});
export type HostedHerdrRow = z.infer<typeof HostedHerdrRowSchema>;

/** Independently derived by the gateway and the runtime from the host configuration. */
export function hostedHerdrAuthorityFromEnv(env: NodeJS.ProcessEnv): HostedHerdrAuthority | undefined {
  if (env.MATRIX_HERDR_IMPORT !== "1" || !env.MATRIX_HERDR_IMPORT_SESSIONS
    || env.MATRIX_HERDR_IMPORT_SESSIONS.length > 1_024 || !env.MATRIX_MACHINE_ID) return undefined;
  return HostedHerdrAuthoritySchema.safeParse({
    ownerId: env.MATRIX_USER_ID ?? env.MATRIX_CLERK_USER_ID,
    runtimeId: JSON.stringify([env.MATRIX_MACHINE_ID, env.MATRIX_RUNTIME_SLOT ?? "primary"]),
  }).data;
}

const RecordSchema = HostedHerdrPaneRefSchema.extend({
  ...HostedHerdrIdentitySchema.shape,
  authority: HostedHerdrAuthoritySchema,
  coreId: HerdrCoreIdSchema,
  spaceId: HostedHerdrGroupIdSchema,
  tabId: HostedHerdrGroupIdSchema,
  admittedAt: z.iso.datetime(),
});

const RegistrySchema = z.strictObject({ version: z.literal(1), entries: z.array(RecordSchema).max(256) });
export type HostedHerdrRecord = z.infer<typeof RecordSchema>;

export function createHostedHerdrRegistry(homePath: string, uid: number) {
  const path = join(homePath, "system", "terminal-workspaces", "hosted-herdr.json");
  let queued = Promise.resolve();

  async function checkDirectory(directory: string) {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o022) !== 0) throw new TerminalRuntimeStorageError();
  }

  async function read(): Promise<HostedHerdrRecord[]> {
    try {
      await checkDirectory(homePath);
      await checkDirectory(dirname(dirname(path)));
      await checkDirectory(dirname(path));
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.uid !== uid || (stat.mode & 0o077) !== 0 || stat.size > 512 * 1024) {
          throw new TerminalRuntimeStorageError();
        }
        const buffer = Buffer.alloc(512 * 1024 + 1);
        const { bytesRead } = await handle.read(buffer);
        if (bytesRead >= buffer.length) throw new TerminalRuntimeStorageError();
        return RegistrySchema.parse(JSON.parse(buffer.subarray(0, bytesRead).toString())).entries;
      } finally { await handle.close(); }
    } catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw new TerminalRuntimeStorageError(error);
    }
  }

  return {
    read,
    readAfterUpdates: () => queued.then(read),
    update<T>(change: (records: HostedHerdrRecord[]) => Promise<{ entries: HostedHerdrRecord[]; result: T }>) {
      const update = queued.then(async () => {
        const previous = await read();
        const { entries, result } = await change(previous);
        if (entries !== previous) {
          await writeTextAtomic(path, JSON.stringify(RegistrySchema.parse({ version: 1, entries })));
        }
        return result;
      });
      queued = update.then(() => undefined, () => undefined);
      return update;
    },
  };
}
