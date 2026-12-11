import { createHash, createPublicKey, verify } from "node:crypto";
import { STORE_ARTIFACT_LIMITS, StoreArtifactSchema, StoreError, storeSignaturePayload, validateStoreArtifact, type StoreSignedArtifact } from "@matrix-os/contracts/store";

export const ARTIFACT_LIMITS = STORE_ARTIFACT_LIMITS;

export type StoreKeyring = ReadonlyMap<string, string>;

export interface VerifiedFile { path: string; bytes: Buffer }

/**
 * R-IN-9b steps 2-4: the sha256 must match, the Ed25519 signature (by a key in the computer's
 * keyring) must cover {listingId, versionId, sha256, reviewState: live}, and every entry must be a
 * safe relative path (no "..", no absolute, no dot-dirs, depth <= 16, <= 2000 files, <= 5 MB each).
 * Only static and vite apps that ship their entry file are accepted (validateStoreArtifact).
 */
export function verifySignedArtifact(signed: StoreSignedArtifact, keyring: StoreKeyring): { files: VerifiedFile[]; manifest: Record<string, unknown> } {
  const bytes = Buffer.from(signed.artifactBase64, "base64");
  if (createHash("sha256").update(bytes).digest("hex") !== signed.artifactSha256) throw new StoreError("invalid_request", new Error("sha_mismatch"));
  const pem = keyring.get(signed.signingKeyId);
  if (!pem) throw new StoreError("invalid_request", new Error("unknown_key"));
  if (signed.reviewState !== "live") throw new StoreError("invalid_request", new Error("not_live"));
  const payload = Buffer.from(storeSignaturePayload({ listingId: signed.listingId, versionId: signed.versionId, artifactSha256: signed.artifactSha256, reviewState: signed.reviewState }));
  let ok = false;
  try { ok = verify(null, payload, createPublicKey(pem), Buffer.from(signed.signature, "base64url")); }
  catch (error) { throw new StoreError("invalid_request", error); }
  if (!ok) throw new StoreError("invalid_request", new Error("bad_signature"));
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString("utf8")); }
  catch (error) { throw new StoreError("invalid_request", error); }
  const artifact = StoreArtifactSchema.safeParse(parsed);
  if (!artifact.success) throw new StoreError("invalid_request", artifact.error);
  if (artifact.data.files.length > ARTIFACT_LIMITS.maxFiles) throw new StoreError("too_large");
  const files: VerifiedFile[] = artifact.data.files.map(file => ({ path: file.path, bytes: Buffer.from(file.base64, "base64") }));
  // The same rules the platform's checks ran before this version went live (paths, one manifest,
  // static or vite with its entry file); a signed artifact that breaks them is still refused.
  const checked = validateStoreArtifact(files);
  if (!checked.ok) {
    if (checked.check === "size") throw new StoreError("too_large", new Error(checked.detail));
    const shape = checked.detail === "needs_server" || checked.detail === "invalid_build" || checked.detail === "missing_built_entry" || checked.detail === "missing_index_html";
    throw new StoreError(shape ? "incompatible" : "invalid_request", new Error(checked.detail));
  }
  return { files, manifest: checked.manifest };
}

/** The computer's keyring: keys bundled with the host, plus `MATRIX_STORE_PUBLIC_KEYS` (JSON id -> PEM). */
export const BUNDLED_STORE_KEYS: Readonly<Record<string, string>> = {
  // The production key id and PEM land with the first STORE_SIGNING_KEY (needs Hamed: secret creation).
};

export function keyringFromEnv(env: NodeJS.ProcessEnv): Map<string, string> {
  const keys = new Map(Object.entries(BUNDLED_STORE_KEYS));
  if (env.MATRIX_STORE_PUBLIC_KEYS) {
    try {
      for (const [id, pem] of Object.entries(JSON.parse(env.MATRIX_STORE_PUBLIC_KEYS) as Record<string, unknown>)) {
        if (/^[a-z0-9-]{1,40}$/.test(id) && typeof pem === "string" && pem.length < 2000) keys.set(id, pem);
      }
    } catch (error) { console.warn("[store] MATRIX_STORE_PUBLIC_KEYS ignored", error instanceof Error ? error.name : "UnknownError"); }
  }
  return keys;
}
