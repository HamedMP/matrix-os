import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { z } from "zod/v4";
import { FREE_UPGRADE_CREDENTIAL_BYTES } from "@matrix-os/contracts/free-upgrade-transfer";
import { inOwnerDirectory, replaceOwnerFile } from "./home.js";
import { BlobRef, type UpgradeBlobStore } from "./blob-store.js";

const supported = [
  ".ssh/id_ed25519", ".ssh/id_ed25519.pub", ".ssh/id_rsa", ".ssh/id_rsa.pub",
  ".ssh/id_ecdsa", ".ssh/id_ecdsa.pub", ".ssh/id_dsa", ".ssh/id_dsa.pub",
  ".config/gh/hosts.yml", ".claude/.credentials.json", ".codex/auth.json",
  ".local/share/opencode/auth.json", ".pi/agent/auth.json",
] as const;
const credential = z.strictObject({
  path: z.enum(supported),
  root: z.enum(["linux", "matrix"]),
  parts: BlobRef,
});
export const CredentialInventory = z.array(credential).max(supported.length * 2);
export type CredentialInventory = z.infer<typeof CredentialInventory>;

function binding(id: string, root: string, path: string) {
  return Buffer.from(JSON.stringify(["matrix-free-upgrade-credential-v1", id, root, path]));
}

export async function exportCredentials(
  id: string, roots: Record<"linux" | "matrix", string>, key: Buffer, store: UpgradeBlobStore, signal: AbortSignal,
): Promise<CredentialInventory> {
  const bundle: CredentialInventory = [];
  let total = 0;
  for (const root of ["linux", "matrix"] as const) {
    for (const path of supported) {
      signal.throwIfAborted();
      await inOwnerDirectory(roots[root], path, false, async (fd, name) => {
        const input = await open(`/proc/self/fd/${fd.fd}/${name}`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const metadata = await input.stat();
          if (!metadata.isFile()) throw new Error("invalid_upgrade_credential");
          total += metadata.size + 28;
          if (total > FREE_UPGRADE_CREDENTIAL_BYTES) throw new Error("upgrade_credential_limit");
          const iv = randomBytes(12);
          const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(binding(id, root, path));
          const contents = async function* () {
            yield iv;
            for await (const chunk of input.createReadStream({ autoClose: false, signal })) yield cipher.update(chunk);
            yield cipher.final();
            yield cipher.getAuthTag();
          };
          const parts = await store.capture(contents(), metadata.size + 28);
          bundle.push({ root, path, parts });
        } finally {
          await input.close();
        }
      }).catch((error: NodeJS.ErrnoException) => {
        // The entire path is opened one directory at a time without following links.
        if (!["ENOENT", "ELOOP", "ENOTDIR"].includes(error.code ?? "")) throw error;
      });
    }
  }
  return bundle;
}

export async function restoreCredentials(
  id: string, roots: Record<"linux" | "matrix", string>, key: Buffer, store: UpgradeBlobStore,
  inventory: CredentialInventory, signal: AbortSignal,
) {
  const total = inventory.reduce((size, entry) => size + entry.parts.reduce((sum, part) => sum + part.size, 0), 0);
  if (total > FREE_UPGRADE_CREDENTIAL_BYTES) throw new Error("upgrade_credential_limit");
  const distinct = new Set(inventory.map(entry => entry.root + "/" + entry.path));
  if (distinct.size !== inventory.length) throw new Error("duplicate_upgrade_credential");
  for (const { path, root, parts } of inventory) {
    // At most one allowlisted (bounded) file is held in memory. Authenticate
    // all its bytes before releasing plaintext to the destination filesystem.
    const expected = parts.reduce((sum, part) => sum + part.size, 0);
    if (expected < 28) throw new Error("invalid_upgrade_credential");
    const bytes = Buffer.alloc(expected);
    let offset = 0;
    for await (const chunk of store.read(parts, expected)) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(binding(id, root, path));
    decipher.setAuthTag(bytes.subarray(-16));
    const contents = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    try {
      await inOwnerDirectory(roots[root], path, true, (fd, name) =>
        replaceOwnerFile(fd, name, (async function* () { yield contents; })(), 0o600, signal),
      );
    } finally {
      contents.fill(0);
    }
  }
}
