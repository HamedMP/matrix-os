import { stripVTControlCharacters } from "node:util";
import { containsCredentialPattern } from "@matrix-os/contracts/command-preview-policy";
import { scrubSecrets } from "../brain/sources/secret-scrub.js";

const HANDOFF_BYTES = 8 * 1024;
const MAX_SCAN_BYTES = 8 * HANDOFF_BYTES;
const REDACTED = "[redacted]";

// Transcripts can stop midway through a PEM block or a quoted value.
const privateKey = /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g;
const credentialHeader = /\b(?:set-cookie|cookie|(?:proxy-)?authorization):[^\r\n]*/gi;
const assignment = /(?:password|passwd|secret|token|cookie|credential|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[=:]\s*(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|[^\s,;}]+)/gi;

/** Scrub the complete source before taking the UTF-8 excerpt used for MC-4 or BM-4. */
export function redactHandoffText(text: string): string {
  if (text.length > MAX_SCAN_BYTES || Buffer.byteLength(text) > MAX_SCAN_BYTES) return "[excerpt too large]";
  const plain = stripVTControlCharacters(text).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
  const scrubbed = scrubSecrets(plain.replace(privateKey, REDACTED).replace(credentialHeader, REDACTED).replace(assignment, REDACTED));
  const safe = scrubbed.split(/\r?\n/).map((line) =>
    containsCredentialPattern(line) ? REDACTED : line,
  ).join("\n");
  if (Buffer.byteLength(safe) <= HANDOFF_BYTES) return safe;
  const excerpt = Buffer.alloc(HANDOFF_BYTES);
  const { written } = new TextEncoder().encodeInto(safe, excerpt);
  return excerpt.toString("utf8", 0, written);
}
