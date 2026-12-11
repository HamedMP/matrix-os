import { createHash } from "node:crypto";
import { constants, lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import {
  ScopeRuntimeIdentitySchema,
  ScopeRuntimeLaunchBindingSchema,
  type ScopeRuntimeIdentity,
  type ScopeRuntimeLaunchBinding,
} from "./protocol.js";

const RecordSchema = z.object({
  version: z.literal(1),
  binding: ScopeRuntimeLaunchBindingSchema,
  identity: ScopeRuntimeIdentitySchema,
  profileId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  state: z.enum(["launching", "launched", "stopped"]),
}).strict();

type BoundRunRecord = z.infer<typeof RecordSchema>;
const MAX_RECORD_BYTES = 2048;

export function boundRunKey(binding: ScopeRuntimeLaunchBinding): string {
  return createHash("sha256").update(JSON.stringify(ScopeRuntimeLaunchBindingSchema.parse(binding))).digest("hex");
}

export function sameRuntimeIdentity(a: ScopeRuntimeIdentity, b: ScopeRuntimeIdentity): boolean {
  return a.runtimeHandle === b.runtimeHandle && a.executionGeneration === b.executionGeneration;
}

async function requirePrivateDirectory(path: string): Promise<void> {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o700) {
    throw new Error("Untrusted scope runtime binding directory");
  }
}

async function syncDirectory(path: string): Promise<void> {
  const fd = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}

/** Supervisor-local state. The runtime unit and its disposable directory never own this journal. */
export function createBoundRunStore(stateRoot: string) {
  const directory = join(stateRoot, "bound-runs");

  async function readByKey(digest: string): Promise<BoundRunRecord> {
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("Invalid scope runtime binding key");
    await requirePrivateDirectory(stateRoot);
    await requirePrivateDirectory(directory);
    const fd = await open(join(directory, digest), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.uid !== process.geteuid?.() || (stat.mode & 0o777) !== 0o600
        || stat.size < 1 || stat.size > MAX_RECORD_BYTES) throw new Error("Untrusted scope runtime binding");
      const data = Buffer.alloc(MAX_RECORD_BYTES + 1);
      const { bytesRead } = await fd.read(data);
      if (bytesRead !== stat.size) throw new Error("Incomplete scope runtime binding");
      const record = RecordSchema.parse(JSON.parse(data.toString("utf8", 0, bytesRead)));
      if (boundRunKey(record.binding) !== digest) throw new Error("Scope runtime binding mismatch");
      return record;
    } finally {
      await fd.close();
    }
  }

  function read(binding: ScopeRuntimeLaunchBinding): Promise<BoundRunRecord> {
    return readByKey(boundRunKey(binding));
  }

  async function writeRecord(path: string, record: BoundRunRecord): Promise<void> {
    const fd = await open(path, "wx", 0o600);
    try {
      await fd.writeFile(JSON.stringify(record));
      await fd.sync();
    } finally {
      await fd.close();
    }
  }

  async function replace(record: BoundRunRecord): Promise<void> {
    const target = join(directory, boundRunKey(record.binding));
    const temp = `${target}.pending`;
    // A restart may leave this run's one scratch file. It carries no authority.
    await rm(temp, { force: true });
    try {
      await writeRecord(temp, record);
      await rename(temp, target);
      await syncDirectory(directory);
    } finally {
      await rm(temp, { force: true });
    }
  }

  return {
    read,
    readByKey,
    async reserve(binding: ScopeRuntimeLaunchBinding, identity: ScopeRuntimeIdentity, profileId: string): Promise<void> {
      await mkdir(stateRoot, { recursive: true, mode: 0o700 });
      await requirePrivateDirectory(stateRoot);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await requirePrivateDirectory(directory);
      await syncDirectory(stateRoot);
      const record = RecordSchema.parse({ version: 1, binding, identity, profileId, state: "launching" });
      // An interrupted record is deliberately retained. Without a committed
      // complete record no workload starts, and no retry can take its place.
      await writeRecord(join(directory, boundRunKey(binding)), record);
      await syncDirectory(directory);
    },
    async advance(binding: ScopeRuntimeLaunchBinding, identity: ScopeRuntimeIdentity, state: "launched" | "stopped"): Promise<void> {
      const previous = await read(binding);
      if (!sameRuntimeIdentity(previous.identity, identity)) throw new Error("Scope runtime binding identity changed");
      if (previous.state === state) {
        await syncDirectory(directory);
        return;
      }
      if (previous.state !== (state === "launched" ? "launching" : "launched")) {
        throw new Error("Scope runtime binding state changed");
      }
      await replace({ ...previous, state });
    },
  };
}
