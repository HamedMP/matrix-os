import { extname } from "node:path";

const REDACTED = "[redacted]";
const CREDENTIAL_NAME = String.raw`(?:[\w-]{1,64}[_-])?(?:(?:api|access|private)[_-]?key|(?:(?:api|access|auth|id|refresh)[_-]?)?token|(?:client[_-]?)?secret|password|passwd|credentials?|(?:proxy[_-]?)?authorization|(?:set[_-]?)?cookie)`;
const CREDENTIAL_FIELD = new RegExp(`^${CREDENTIAL_NAME}$`, "i");
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(\b${CREDENTIAL_NAME}["']?[ \t]*[=:][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;'"<>&#]+)`,
  "gi",
);
const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,32}PRIVATE KEY-----|$)/g;
const AUTH_HEADER = /(\b(?:proxy[-_])?authorization["']?[ \t]*[=:][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|(?:(?:Bearer|Basic)[ \t]+)?[^\s,;'"<>]+)/gi;
const AUTH_VALUE = /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+\/=-]{16,}/gi;
const PROVIDER_KEY = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}|\bxox[abposr]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s/@]+@/gi;
const CREDENTIAL_FILENAME = /^(?:\.env.*|auth\.json|credentials\.json|antigravity-oauth-token|mcp_oauth_tokens\.json|id_ed25519)$|\.(?:pem|p12)$/i;

export function isImportCredentialFile(name: string): boolean {
  return CREDENTIAL_FILENAME.test(name);
}

function redactText(text: string): string {
  return text.replace(PRIVATE_KEY, REDACTED)
    .replace(AUTH_HEADER, `$1${REDACTED}`)
    .replace(CREDENTIAL_ASSIGNMENT, `$1${REDACTED}`)
    .replace(AUTH_VALUE, REDACTED)
    .replace(PROVIDER_KEY, REDACTED)
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`);
}

function redactRecord(text: string): string {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return redactText(text);
    throw error;
  }
  let changed = false;
  const sanitized = JSON.stringify(record, (key, value: unknown) => {
    const next = CREDENTIAL_FIELD.test(key) ? REDACTED : typeof value === "string" ? redactText(value) : value;
    changed ||= next !== value;
    return next;
  });
  return changed ? sanitized : text;
}

/** Redact credentials while preserving the original transcript format and session metadata. */
export function redactImportTranscript(path: string, bytes: Buffer): Buffer {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const extension = extname(path).toLowerCase();
  const sanitized = extension === ".jsonl" ? text.replace(/[^\r\n]+/g, redactRecord)
    : extension === ".json" ? redactRecord(text) : redactText(text);
  return sanitized === text ? bytes : Buffer.from(sanitized, "utf8");
}
