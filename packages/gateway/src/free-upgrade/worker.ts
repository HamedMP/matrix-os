import { constants } from "node:fs";
import { lstat, mkdtemp, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod/v4";
import {
  FREE_UPGRADE_DATA_LIMIT, FREE_UPGRADE_MANIFEST_BYTES, FREE_UPGRADE_MAX_OBJECTS, FREE_UPGRADE_STORAGE_PATH,
  FreeUpgradeCommand, FreeUpgradeDigest,
} from "@matrix-os/contracts/free-upgrade-transfer";
import { BlobRef, createUpgradeBlobStore, digest, type UpgradeBlobStore } from "./blob-store.js";
import { captureHome, HomeEntry, inOwnerDirectory, replaceOwnerFile, restoreHome, verifyHome } from "./home.js";
import { CredentialInventory, exportCredentials, restoreCredentials } from "./credentials.js";
import { captureKernel, capturePostgres, captureSnapshotFile, pgInventory, restoreKernel, restorePostgres, runHostControl } from "./databases.js";

const bridgeFiles = ["synapse.tar.gz", "mautrix-telegram.tar.gz", "mautrix-whatsapp.tar.gz",
  "synapse-db.sql", "mautrix-telegram-db.sql", "mautrix-whatsapp-db.sql"] as const;
const Manifest = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  phase: z.enum(["warm", "final", "rollback"]),
  home: z.array(HomeEntry).max(FREE_UPGRADE_MAX_OBJECTS),
  postgres: BlobRef,
  postgresInventory: FreeUpgradeDigest.nullable(),
  kernel: BlobRef.nullable(),
  credentials: CredentialInventory,
  messaging: z.array(z.strictObject({ name: z.enum(bridgeFiles), parts: BlobRef })).max(bridgeFiles.length),
});
type Manifest = z.infer<typeof Manifest>;
export const FREE_UPGRADE_HOST_DIRECTORY = "/var/lib/matrix/free-upgrade";
export const FREE_UPGRADE_FENCE_FILE = "/opt/matrix/free-upgrade-fence";
const ownerRoot = "/home/matrix";
const roots = { matrix: join(ownerRoot, "home"), linux: ownerRoot };

async function readFileBounded(path: string, maximum: number): Promise<Buffer | null> {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
  if (!fd) return null;
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > maximum) throw new Error("upgrade_state_file_invalid");
    const buffer = Buffer.alloc(stat.size);
    const read = await fd.read(buffer, 0, stat.size, 0);
    if (read.bytesRead !== stat.size) throw new Error("upgrade_state_file_truncated");
    return buffer;
  } finally {
    await fd.close();
  }
}

async function writeState(path: string, bytes: Buffer | string) {
  const temp = path + ".tmp";
  await rm(temp, { force: true });
  await writeFile(temp, bytes, { flag: "wx", mode: 0o600 });
  await rename(temp, path);
}

async function captureMessaging(id: string, tmp: string, store: UpgradeBlobStore, signal: AbortSignal) {
  const [settings, stateRoot] = await Promise.all([
    "/etc/matrix/messaging.env", "/var/lib/matrix-messaging",
  ].map(path => lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  })));
  if (!settings?.isFile() && !stateRoot?.isDirectory()) return [];
  await runHostControl("capture_messaging", id, signal, tmp);
  const versions = await readdir(join(tmp, "messaging"));
  if (versions.length !== 1 || !/^\d{8}T\d{6}Z$/.test(versions[0])) throw new Error("upgrade_messaging_snapshot_missing");
  const directory = join(tmp, "messaging", versions[0]);
  const files: Manifest["messaging"] = [];
  for (const name of bridgeFiles) {
    const path = join(directory, name);
    const metadata = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!metadata) continue;
    if (!metadata.isFile()) throw new Error("upgrade_bridge_snapshot_invalid");
    const parts = await captureSnapshotFile(path, store, signal, FREE_UPGRADE_DATA_LIMIT);
    files.push({ name, parts });
  }
  return files;
}

async function restoreMessaging(
  id: string, tmp: string, files: Manifest["messaging"], store: UpgradeBlobStore, signal: AbortSignal,
) {
  if (files.length === 0) return;
  if (new Set(files.map(item => item.name)).size !== files.length) throw new Error("duplicate_upgrade_bridge_file");
  for (const file of files) {
    await inOwnerDirectory(tmp, file.name, false, (fd, name) =>
      replaceOwnerFile(fd, name, store.read(file.parts, FREE_UPGRADE_DATA_LIMIT), 0o600, signal),
    );
  }
  await runHostControl("restore_messaging", id, signal, tmp);
}

function decode(bytes: Buffer, id: string, phase: "warm" | "final" | "rollback") {
  const parsed = Manifest.parse(JSON.parse(bytes.toString("utf8")));
  if (parsed.id !== id || parsed.phase !== phase) throw new Error("wrong_upgrade_manifest");
  return parsed;
}

async function execute(command: FreeUpgradeCommand, directory: string, signal: AbortSignal) {
  const { id, operation } = command;
  if (operation === "quiesce") {
    if (!command.storageToken) throw new Error("upgrade_recovery_token_missing");
    await writeState(join(directory, "recovery.json"), JSON.stringify({
      id, machine: command.machine, storageToken: command.storageToken,
    }));
    await runHostControl(operation, id, signal);
    return;
  }
  if (["resume_source", "activate", "discard", "thaw_rollback"].includes(operation)) {
    await runHostControl(operation === "thaw_rollback" ? "resume_source" : operation, id, signal);
    return;
  }
  const key = Buffer.from(command.dataKey ?? "", "base64url");
  if (key.length !== 32) throw new Error("upgrade_key_missing");
  const store = createUpgradeBlobStore(command, process.env.PLATFORM_INTERNAL_URL ?? "", signal);
  const warm = join(directory, "warm-manifest.json");
  const final = join(directory, "final-manifest.json");
  const phase = operation === "capture_rollback" ? "rollback"
    : operation === "capture_warm" || operation === "restore_warm" ? "warm" : "final";
  if (operation === "verify") {
    const bytes = await readFileBounded(final, FREE_UPGRADE_MANIFEST_BYTES);
    if (!bytes) throw new Error("upgrade_final_manifest_missing");
    const manifest = decode(bytes, id, "final");
    await runHostControl("verify_target", id, signal);
    await verifyHome(roots.matrix, manifest.home, signal);
    if (await pgInventory(signal) !== manifest.postgresInventory) throw new Error("upgrade_database_inventory_mismatch");
    return;
  }

  const temporary = await mkdtemp(join(tmpdir(), `matrix-free-upgrade-${id}-`));
  try {
    const priorBytes = phase === "final" ? await readFileBounded(warm, FREE_UPGRADE_MANIFEST_BYTES) : null;
    const previous = priorBytes ? decode(priorBytes, id, "warm").home : [];
    if (operation === "capture_warm" || operation === "capture_final" || operation === "capture_rollback") {
      if (phase !== "warm") await runHostControl("assert_fenced", id, signal);
      const checkpointPath = phase === "rollback" ? join(directory, "rollback-manifest.json") : phase === "warm" ? warm : final;
      const checkpoint = await readFileBounded(checkpointPath, FREE_UPGRADE_MANIFEST_BYTES);
      if (checkpoint) {
        await store.putManifest(phase, checkpoint);
        return;
      }
      const home = await captureHome(roots.matrix, store, signal, phase === "warm", previous);
      const postgres = await capturePostgres(store, signal);
      const kernel = await captureKernel(roots.matrix, temporary, store, signal);
      const messaging = await captureMessaging(id, temporary, store, signal);
      const credentials = phase !== "warm" ? await exportCredentials(id, roots, key, store, signal) : [];
      const inventory = phase !== "warm" ? await pgInventory(signal) : null;
      const payload = Buffer.from(JSON.stringify({
        version: 1, id, phase, home, postgres, postgresInventory: inventory, kernel, messaging, credentials,
      } satisfies Manifest));
      if (payload.length > FREE_UPGRADE_MANIFEST_BYTES) throw new Error("upgrade_manifest_size");
      await writeState(checkpointPath, payload);
      await store.putManifest(phase, payload);
      return;
    }
    if (phase === "rollback") throw new Error("upgrade_rollback_is_export_only");
    const payload = await store.getManifest(phase);
    const manifest = decode(payload, id, phase);
    await runHostControl("begin_restore", id, signal);
    try {
      await restoreHome(roots.matrix, manifest.home, previous, store, signal);
      await restorePostgres(manifest.postgres, store, signal);
      await restoreKernel(roots.matrix, manifest.kernel, store, signal);
      await restoreMessaging(id, temporary, manifest.messaging, store, signal);
      await restoreCredentials(id, roots, key, store, manifest.credentials, signal);
      if (phase === "final" && await pgInventory(signal) !== manifest.postgresInventory) {
        throw new Error("upgrade_database_inventory_mismatch");
      }
      await runHostControl("mark_restore", id, signal);
      await writeState(phase === "warm" ? warm : final, payload);
    } finally {
      await runHostControl("end_restore", id, AbortSignal.timeout(30_000));
    }
  } finally {
    key.fill(0);
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function runUpgradeHostWorker(requestFile: string) {
  const request = await readFileBounded(requestFile, 4096);
  if (!request) throw new Error("upgrade_request_missing");
  const command = FreeUpgradeCommand.parse(JSON.parse(request.toString("utf8")));
  if (requestFile !== join(FREE_UPGRADE_HOST_DIRECTORY, command.id, command.operation + ".json")
    || command.owner !== process.env.MATRIX_CLERK_USER_ID || command.machine !== process.env.MATRIX_MACHINE_ID) {
    throw new Error("upgrade_worker_identity_mismatch");
  }
  await rm(requestFile, { force: true });
  request.fill(0);
  const directory = dirname(requestFile);
  const state = join(directory, command.operation + ".result");
  try {
    await execute(command, directory, AbortSignal.timeout(command.operation === "capture_warm" || command.operation === "restore_warm" ? 75 * 60_000 : 14 * 60_000));
    await writeState(state, "complete");
  } catch (error: unknown) {
    console.error("[free-upgrade] guest job failed", error instanceof Error ? error.name : typeof error);
    await writeState(state, "failed");
  }
}

const RecoverRequest = z.strictObject({
  id: z.uuid(), machine: z.string().min(1).max(128), storageToken: FreeUpgradeDigest,
});
async function recoverFence(file: string) {
  const request = await readFileBounded(file, 512);
  if (!request) return;
  const bound = RecoverRequest.parse(JSON.parse(request.toString("utf8")));
  if (file !== join(FREE_UPGRADE_HOST_DIRECTORY, bound.id, "recovery.json")
    || bound.machine !== process.env.MATRIX_MACHINE_ID) throw new Error("upgrade_recovery_identity_mismatch");
  const url = new URL(FREE_UPGRADE_STORAGE_PATH + "/" + bound.id, process.env.PLATFORM_INTERNAL_URL ?? "");
  if (url.protocol !== "https:") throw new Error("upgrade_storage_unavailable");
  const response = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${bound.storageToken}`, "content-type": "application/json", "x-matrix-machine-id": bound.machine },
    body: JSON.stringify({ action: "thaw" }),
  });
  const reader = response.body?.getReader();
  if (!response.ok || !reader) {
    await reader?.cancel();
    return;
  }
  const bytes = Buffer.alloc(512);
  let length = 0;
  try {
    while (true) {
      const row = await reader.read();
      if (row.done) break;
      if (length + row.value.length > bytes.length) return;
      bytes.set(row.value, length);
      length += row.value.length;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const decision = z.strictObject({ thaw: z.boolean() }).parse(JSON.parse(bytes.subarray(0, length).toString("utf8")));
  if (decision.thaw) await runHostControl("resume_source", bound.id, AbortSignal.timeout(30_000));
}

if (process.argv[1]?.endsWith("/free-upgrade/worker.js")) {
  const file = process.argv[2];
  if (!file) throw new Error("upgrade_request_missing");
  if (file === "--recover" && process.argv[3]) await recoverFence(process.argv[3]);
  else await runUpgradeHostWorker(file);
}
