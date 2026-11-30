import { createHash } from "node:crypto";
import { z } from "zod/v4";
import {
  FREE_UPGRADE_CHUNK_BYTES, FREE_UPGRADE_MANIFEST_BYTES, FREE_UPGRADE_STORAGE_PATH,
  FreeUpgradeDigest, FreeUpgradeStorageResponse, type FreeUpgradeCommand,
} from "@matrix-os/contracts/free-upgrade-transfer";

const DigestBytes = z.strictObject({
  hash: FreeUpgradeDigest,
  size: z.number().int().positive().max(FREE_UPGRADE_CHUNK_BYTES),
});
export const BlobRef = z.array(DigestBytes).max(8192);
export type BlobRef = z.infer<typeof BlobRef>;

async function content(response: Response, max: number): Promise<Buffer> {
  const length = response.headers.get("content-length");
  const size = length === null ? null : Number(length);
  if (!response.ok || !response.body || (size !== null && (!Number.isSafeInteger(size) || size <= 0 || size > max))) {
    await response.body?.cancel();
    throw new Error("upgrade_object_unavailable");
  }
  const bytes = Buffer.alloc(size ?? max);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    while (true) {
      const row = await reader.read();
      if (row.done) break;
      if (offset + row.value.length > bytes.length) throw new Error("upgrade_object_too_large");
      bytes.set(row.value, offset);
      offset += row.value.length;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (offset === 0 || (size !== null && offset !== size)) throw new Error("upgrade_object_truncated");
  return bytes.subarray(0, offset);
}

export function digest(data: Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

export function createUpgradeBlobStore(command: FreeUpgradeCommand, origin: string, operationSignal: AbortSignal) {
  const scope = new URL(FREE_UPGRADE_STORAGE_PATH + "/" + command.id, origin);
  if (scope.protocol !== "https:" || !command.storageToken) throw new Error("upgrade_storage_unavailable");
  const token = command.storageToken;
  function deadline(ms: number) {
    return AbortSignal.any([operationSignal, AbortSignal.timeout(ms)]);
  }
  async function presign(input: { action: "read"; object: string } | { action: "write"; object: string; size: number }) {
    const response = await fetch(scope, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-matrix-machine-id": command.machine },
      body: JSON.stringify(input), redirect: "error", signal: deadline(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("upgrade_storage_refused");
    }
    return FreeUpgradeStorageResponse.parse(JSON.parse((await content(response, 4096)).toString("utf8")));
  }
  async function put(object: string, bytes: Buffer) {
    const permit = await presign({ action: "write", object, size: bytes.length });
    if ("exists" in permit) return;
    const upload = await fetch(permit.url, {
      method: "PUT", body: Uint8Array.from(bytes),
      headers: { "content-length": String(bytes.length) },
      redirect: "error", signal: deadline(30_000),
    });
    await upload.body?.cancel();
    if (!upload.ok) throw new Error("upgrade_upload_failed");
  }
  async function get(object: string, max: number) {
    const permit = await presign({ action: "read", object });
    if (!("url" in permit)) throw new Error("upgrade_download_refused");
    return content(await fetch(permit.url, { redirect: "error", signal: deadline(30_000) }), max);
  }

  return {
    async capture(stream: AsyncIterable<Uint8Array>, limit: number): Promise<BlobRef> {
      const chunks: BlobRef = [];
      let total = 0;
      let used = 0;
      const buffer = Buffer.alloc(Math.max(1, Math.min(FREE_UPGRADE_CHUNK_BYTES, limit)));
      const flush = async () => {
        const bytes = buffer.subarray(0, used);
        const hash = digest(bytes);
        await put(hash, bytes);
        chunks.push({ hash, size: used });
        used = 0;
      };
      for await (const value of stream) {
        total += value.length;
        if (total > limit) throw new Error("upgrade_object_limit");
        for (let offset = 0; offset < value.length;) {
          const length = Math.min(buffer.length - used, value.length - offset);
          buffer.set(value.subarray(offset, offset + length), used);
          used += length;
          offset += length;
          if (used === buffer.length) await flush();
        }
      }
      if (used > 0) await flush();
      return chunks;
    },

    async *read(parts: BlobRef, limit: number): AsyncGenerator<Buffer> {
      let total = 0;
      for (const part of parts) {
        total += part.size;
        if (total > limit) throw new Error("upgrade_object_limit");
        const bytes = await get(part.hash, part.size);
        if (bytes.length !== part.size || digest(bytes) !== part.hash) throw new Error("upgrade_object_hash_mismatch");
        yield bytes;
      }
    },
    putManifest: (phase: "warm" | "final" | "rollback", bytes: Buffer) => put(phase, bytes),
    getManifest: (phase: "warm" | "final") => get(phase, FREE_UPGRADE_MANIFEST_BYTES),
  };
}
export type UpgradeBlobStore = ReturnType<typeof createUpgradeBlobStore>;
