import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { resolveWithinHome } from "../path-security.js";

export const DISCOVERY_HOST_KEY_PATH = "data/discovery/.host-key";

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

export async function loadOrCreateDiscoveryHostKey(homePath: string): Promise<DiscoveryHostKey> {
  const path = resolveWithinHome(homePath, DISCOVERY_HOST_KEY_PATH);
  if (!path) throw new Error("discovery host key path escapes home");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(path, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  } catch (error: unknown) {
    if (!isErrno(error, "EEXIST")) throw error;
  }
  const hex = (await readFile(path, "utf8")).trim();
  if (!/^[a-f0-9]{64}$/.test(hex)) throw new Error("discovery host key is malformed");
  return hostKeyFromBytes(Buffer.from(hex, "hex"));
}
