import { randomBytes } from "node:crypto";
import { DISCOVERY_ID_PREFIXES, type DiscoveryIdKind } from "@matrix-os/contracts/discovery";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** 128 random bits as 26 lowercase base32 characters. */
export function randomBase32(bytes = 16): string {
  const buffer = randomBytes(bytes);
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function newDiscoveryId(kind: DiscoveryIdKind): string {
  return `${DISCOVERY_ID_PREFIXES[kind]}_${randomBase32()}`;
}
