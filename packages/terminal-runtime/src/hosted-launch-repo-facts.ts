import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { TerminalTab } from "@matrix-os/contracts";
import { StudioSpaceRepoKeySchema } from "@matrix-os/contracts/studio";
import { z } from "zod/v4";
import { writeTextAtomic } from "./workspace-store.js";
import { readHostedLaunchRepo } from "./hosted-launch-repo.js";

export interface HostedLaunchRepoScope {
  homePath: string;
  ownerId: string;
  runtimeSlot: string;
  machineId: string;
}

type RepoSource = "runtime" | "native";
type LaunchTab = Pick<TerminalTab, "id" | "workspaceId" | "incarnation" | "accessScope">;
export type HostedLaunchRepoWriter = (tab: LaunchTab, repoKey: string) => Promise<void>;
export interface HostedLaunchRepoRecorder {
  capture(cwd: string, expectedCwd?: string): Promise<string | undefined>;
  record: HostedLaunchRepoWriter;
}

export function hostedLaunchRepoRecorder(homePath: string, source: RepoSource, env?: NodeJS.ProcessEnv): HostedLaunchRepoRecorder | undefined {
  const scope = hostedLaunchRepoScope(homePath, env);
  return scope ? {
    capture: (cwd, expectedCwd) => readHostedLaunchRepo(homePath, cwd, { expectedCwd }),
    record: createHostedLaunchRepoWriter(scope, source),
  } : undefined;
}

const MAX_FACTS = 4096;
const MAX_PENDING_WRITES = 64;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const FactKey = z.string().regex(/^tws_[a-f0-9]{32}:tt_[a-f0-9]{32}:ti_[a-f0-9]{32}$/);
const RepoFile = z.strictObject({ version: z.literal(1), entries: z.record(FactKey, StudioSpaceRepoKeySchema) });

export function hostedLaunchRepoScope(homePath: string, env: NodeJS.ProcessEnv = process.env): HostedLaunchRepoScope | undefined {
  const ownerId = env.MATRIX_USER_ID ?? env.MATRIX_CLERK_USER_ID;
  if (!ownerId) return undefined;
  return { homePath, ownerId, runtimeSlot: env.MATRIX_RUNTIME_SLOT?.trim() || "primary", machineId: env.MATRIX_MACHINE_ID ?? "" };
}

function fileOf(scope: HostedLaunchRepoScope, source: RepoSource): string {
  const namespace = createHash("sha256").update(JSON.stringify([scope.ownerId, scope.runtimeSlot, scope.machineId])).digest("hex");
  return join(scope.homePath, "system", "terminal-workspaces", `launch-repos-${namespace}-${source}.json`);
}

async function readFileFacts(path: string): Promise<Map<string, string>> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const entry = await file.stat();
      if (!entry.isFile() || entry.size > MAX_FILE_BYTES || entry.mode & 0o077) throw new Error("Invalid launch repository facts");
      const bytes = Buffer.alloc(entry.size + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== entry.size) throw new Error("Launch repository facts changed during read");
      const facts = RepoFile.parse(JSON.parse(bytes.subarray(0, bytesRead).toString("utf8")));
      const entries = Object.entries(facts.entries);
      if (entries.length > MAX_FACTS) throw new Error("Too many launch repository facts");
      return new Map(entries);
    } finally { await file.close(); }
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return new Map();
    throw error;
  }
}

/** Each producer owns a separate file. First observations survive retries and same-incarnation restore. */
export function createHostedLaunchRepoWriter(scope: HostedLaunchRepoScope, source: RepoSource): HostedLaunchRepoWriter {
  const path = fileOf(scope, source);
  let current = Promise.resolve();
  let pending = 0;
  return (tab, raw) => {
    const key = FactKey.safeParse(`${tab.workspaceId}:${tab.id}:${tab.incarnation}`);
    const repo = StudioSpaceRepoKeySchema.safeParse(raw);
    if (tab.accessScope !== "owner" || !key.success || !repo.success || pending >= MAX_PENDING_WRITES) return Promise.resolve();
    pending += 1;

    current = current.then(async () => {
      const entries = await readFileFacts(path);
      if (entries.has(key.data)) return;
      if (entries.size >= MAX_FACTS) {
        const oldest = entries.keys().next().value;
        if (oldest) entries.delete(oldest);
      }
      entries.set(key.data, repo.data);
      await writeTextAtomic(path, `${JSON.stringify({ version: 1, entries: Object.fromEntries(entries) })}\n`);
    }).catch((error: unknown) => {
      console.warn("[terminal-runtime] launch repository facts write failed", error instanceof Error ? error.name : "unknown_error");
    }).finally(() => { pending -= 1; });
    return current;
  };
}

/** Publish advisory metadata without delaying an acknowledged terminal or its workspace queue. */
export function enqueueHostedLaunchRepo(recorder: HostedLaunchRepoRecorder | undefined, tab: LaunchTab, repoKey?: string): void {
  if (!recorder || !repoKey) return;
  void recorder.record(tab, repoKey).catch((error: unknown) => {
    console.warn("[terminal-runtime] launch repository facts unavailable", error instanceof Error ? error.name : "unknown_error");
  });
}

export async function readHostedLaunchRepoFacts(scope: HostedLaunchRepoScope): Promise<ReadonlyMap<string, string>> {
  const files = await Promise.allSettled([readFileFacts(fileOf(scope, "runtime")), readFileFacts(fileOf(scope, "native"))]);
  const facts = new Map<string, string>();
  for (const result of files) {
    if (result.status === "rejected") {
      console.warn("[terminal-runtime] launch repository facts read failed", result.reason instanceof Error ? result.reason.name : "unknown_error");
      continue;
    }
    for (const [key, repo] of result.value) if (!facts.has(key)) facts.set(key, repo);
  }
  return facts;
}
