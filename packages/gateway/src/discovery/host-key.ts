import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { link, lstat, mkdir, opendir, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveWithinHome } from "../path-security.js";
import { LEGACY_DISCOVERY_HOST_KEY_PATH } from "./host-key-paths.js";

/**
 * The key and its temp files live in their own folder, which the generic file API refuses
 * (`DENIED_FILE_API_PREFIXES` in path-security.ts) and the home mirror never syncs
 * (`DEFAULT_IGNORE_PATH_PREFIXES` in sync/home-mirror-ignore.ts): the key stays on this host.
 */
export const DISCOVERY_HOST_KEY_PATH = "data/discovery/secrets/host-key";
const HOST_KEY_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const HOST_KEY_TEMP_NAME = /^host-key\.[a-f0-9]{12}\.tmp$/;

/**
 * Host-scoped secret for respondent emails: an HMAC for lookups and AES-GCM
 * for the stored address. Created once with `{ flag: "wx" }` and mode 0600;
 * never logged.
 */
export interface DiscoveryHostKey {
  emailHmac(email: string): string;
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

export function hostKeyFromBytes(secret: Buffer): DiscoveryHostKey {
  if (secret.length !== 32) throw new Error("discovery host key must be 32 bytes");
  const macKey = createHmac("sha256", secret).update("discovery:email-hmac:v1").digest();
  const encKey = createHmac("sha256", secret).update("discovery:email-enc:v1").digest();
  return {
    emailHmac: (email) => createHmac("sha256", macKey).update(email.trim().toLowerCase()).digest("hex"),
    encrypt(plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", encKey, iv);
      const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return `v1.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${body.toString("base64url")}`;
    },
    decrypt(ciphertext) {
      const [version, iv, tag, body] = ciphertext.split(".");
      if (version !== "v1" || !iv || !tag || body === undefined) throw new Error("unsupported ciphertext");
      const decipher = createDecipheriv("aes-256-gcm", encKey, Buffer.from(iv, "base64url"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
    },
  };
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

export async function sweepDiscoveryHostKeyTemps(homePath: string): Promise<void> {
  const cutoff = Date.now() - HOST_KEY_TEMP_MAX_AGE_MS;
  try {
    let directory = await realpath(homePath);
    for (const component of dirname(DISCOVERY_HOST_KEY_PATH).split("/")) {
      directory = join(directory, component);
      if (!(await lstat(directory)).isDirectory()) return;
    }

    for await (const entry of await opendir(directory)) {
      if (!HOST_KEY_TEMP_NAME.test(entry.name)) continue;
      const path = join(directory, entry.name);
      try {
        const info = await lstat(path);
        if (info.isFile() && info.mtimeMs < cutoff) await unlink(path);
      } catch (error: unknown) {
        if (!isErrno(error, "ENOENT")) throw error;
      }
    }
  } catch (error: unknown) {
    if (!isErrno(error, "ENOENT")) throw error;
  }
}

export async function loadOrCreateDiscoveryHostKey(homePath: string): Promise<DiscoveryHostKey> {
  const path = resolveWithinHome(homePath, DISCOVERY_HOST_KEY_PATH);
  const legacyPath = resolveWithinHome(homePath, LEGACY_DISCOVERY_HOST_KEY_PATH);
  if (!path || !legacyPath) throw new Error("discovery host key path escapes home");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await sweepDiscoveryHostKeyTemps(homePath).catch((error: unknown) =>
    console.warn("[discovery] host key temp sweep failed", error instanceof Error ? error.name : "UnknownError"),
  );
  const existing = await readKey(path);
  if (existing) return hostKeyFromBytes(existing);

  const legacy = await readKey(legacyPath);
  if (legacy) {
    try {
      await link(legacyPath, path);
    } catch (error: unknown) {
      // Another starter can publish the key and remove the old name before we link it.
      if (!isErrno(error, "EEXIST") && !isErrno(error, "ENOENT")) throw error;
    }
    const migrated = await readKey(path);
    if (!migrated?.equals(legacy)) throw new Error("discovery host key migration failed");
    try {
      await unlink(legacyPath);
    } catch (error: unknown) {
      if (!isErrno(error, "ENOENT")) throw error;
    }
    return hostKeyFromBytes(migrated);
  }

  // Publish atomically: write a private temp file in full, then hard-link it into place.
  // link() fails if another process won the race, and a crash never leaves a partial key.
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  try {
    await link(temp, path);
  } catch (error: unknown) {
    if (!isErrno(error, "EEXIST")) throw error;
  } finally {
    await unlink(temp).catch((error: unknown) => console.warn("[discovery] host key temp cleanup failed", error instanceof Error ? error.name : "UnknownError"));
  }
  const key = await readKey(path);
  if (!key) throw new Error("discovery host key is malformed");
  return hostKeyFromBytes(key);
}

/**
 * The key bytes, or null when missing. A malformed file fails closed: keys are only ever
 * published whole (temp file + link), so a malformed one is not a crash leftover to replace,
 * and replacing it automatically could race another starter and split the key.
 */
async function readKey(path: string): Promise<Buffer | null> {
  let hex: string;
  try {
    hex = (await readFile(path, "utf8")).trim();
  } catch (error: unknown) {
    if (isErrno(error, "ENOENT")) return null;
    throw error;
  }
  if (/^[a-f0-9]{64}$/.test(hex)) return Buffer.from(hex, "hex");
  throw new Error("discovery host key is malformed");
}
