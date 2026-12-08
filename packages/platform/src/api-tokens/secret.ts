import { createHash, randomBytes } from 'node:crypto';
import { API_TOKEN_PREFIX, API_TOKEN_SECRET_PATTERN } from '@matrix-os/contracts/public-api';

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(text: string): string {
  let crc = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

/** A new token secret: 32 random bytes in base32, then a CRC so secret scanners can recognise it (spec 2773 K2). */
export function generateTokenSecret(): string {
  const body = base32(randomBytes(32));
  return `${API_TOKEN_PREFIX}${body}${crc32(`${API_TOKEN_PREFIX}${body}`)}`;
}

/** Shape and checksum only; the database decides whether it is a real token. */
export function isWellFormedTokenSecret(secret: string): boolean {
  if (!API_TOKEN_SECRET_PATTERN.test(secret)) return false;
  const body = secret.slice(0, -8);
  return crc32(body) === secret.slice(-8);
}

export function hashTokenSecret(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

export function newTokenId(): string {
  return `tok_${base32(randomBytes(13)).slice(0, 20)}`;
}
