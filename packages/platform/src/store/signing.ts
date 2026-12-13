import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { storeSignaturePayload } from '@matrix-os/contracts/store';

export interface StoreSigner {
  keyId: string; publicKeyPem: string;
  sign(input: { listingId: string; versionId: string; artifactSha256: string; reviewState: string }): string;
  /** Signs another Store payload (the kill list) with the same key. */
  signPayload(payload: string): string;
}

function fromKey(keyId: string, privateKey: KeyObject): StoreSigner {
  const publicKeyPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
  return {
    keyId,
    publicKeyPem,
    sign: input => sign(null, Buffer.from(storeSignaturePayload(input)), privateKey).toString('base64url'),
    signPayload: payload => sign(null, Buffer.from(payload), privateKey).toString('base64url'),
  };
}

/**
 * Ed25519 artifact signing (spec 2786). Production reads `STORE_SIGNING_KEY` (PKCS#8 PEM) and
 * `STORE_SIGNING_KEY_ID`; without them production has no signer and community installs stay
 * unavailable. Local development gets an ephemeral key that dies with the process.
 */
export function resolveStoreSigner(env: { NODE_ENV?: string; STORE_SIGNING_KEY?: string; STORE_SIGNING_KEY_ID?: string }): StoreSigner | null {
  if (env.STORE_SIGNING_KEY && env.STORE_SIGNING_KEY_ID && /^[a-z0-9-]{1,40}$/.test(env.STORE_SIGNING_KEY_ID)) {
    try {
      const key = createPrivateKey(env.STORE_SIGNING_KEY);
      if (key.asymmetricKeyType !== 'ed25519') {
        console.warn('[store] signing key must be Ed25519');
        return null;
      }
      return fromKey(env.STORE_SIGNING_KEY_ID, key);
    }
    catch (error) {
      console.warn('[store] signing key unusable', error instanceof Error ? error.name : 'UnknownError');
      return null;
    }
  }
  if (env.NODE_ENV === 'production') return null;
  return fromKey('dev-ephemeral', generateKeyPairSync('ed25519').privateKey);
}
