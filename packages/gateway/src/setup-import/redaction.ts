import { extname } from "node:path";

const REDACTED = "[redacted]";
const CREDENTIAL_NAME = String.raw`(?:[\w-]{1,64}[_-])?(?:(?:api|access|private)[_-]?key|(?:(?:api|access|auth|id|refresh)[_-]?)?token|(?:client[_-]?)?secret|password|passwd|credentials?|(?:proxy[_-]?)?authorization|(?:set[_-]?)?cookie)`;
const CREDENTIAL_FIELD = new RegExp(`^${CREDENTIAL_NAME}$`, "i");
const CREDENTIAL_ASSIGNMENT = new RegExp(
  String.raw`(\b${CREDENTIAL_NAME}["']?[ \t]*[=:][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;'"<>&#]+)`,
  "gi",
);
const PRIVATE_KEY = /-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,32}PRIVATE KEY-----|$)/g;
const MULTILINE_PRIVATE_KEY = /-----BEGIN [A-Z ]{0,32}PRIVATE KEY-----[ \t]*\r?\n[\s\S]*?-----END [A-Z ]{0,32}PRIVATE KEY-----/g;
const AUTH_HEADER = /(\b(?:proxy[-_])?authorization["']?[ \t]*[=:][ \t]*)(?:"[^"\r\n]*"|'[^'\r\n]*'|(?:(?:Bearer|Basic)[ \t]+)?[^\s,;'"<>]+)/gi;
const AUTH_VALUE = /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+\/=-]{16,}/gi;
const PROVIDER_KEY = new RegExp([
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\b(?:npm|hf)_[A-Za-z0-9]{20,}/,
  /\bxox[abeposr]-[A-Za-z0-9-]{10,}/,
  /\bAIza[A-Za-z0-9_-]{35}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
].map((pattern) => pattern.source).join("|"), "g");
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s/@]+@/gi;
const CREDENTIAL_FILENAME = /^(?:\.env.*|auth\.json|\.?credentials\.json|oauth_creds\.json|antigravity-oauth-token|mcp_oauth_tokens\.json|id_(?:ed25519|rsa|ecdsa|dsa)|\.(?:netrc|npmrc|pypirc))$|\.(?:pem|p12|key)$/i;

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

function redactRecord(text: string, onInvalid = redactText): string {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return onInvalid(text);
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

function redactLines(text: string): string {
  return text.replace(MULTILINE_PRIVATE_KEY, REDACTED).replace(/[^\r\n]+/g, (line) => redactRecord(line));
}

/** Best-effort redaction of recognized fields and token shapes, preserving session metadata. */
export function redactImportTranscript(path: string, bytes: Buffer): Buffer {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const extension = extname(path).toLowerCase();
  const sanitized = extension === ".jsonl" ? redactLines(text)
    : extension === ".json" ? redactRecord(text) : redactText(text);
  return sanitized === text ? bytes : Buffer.from(sanitized, "utf8");
}

/** Legacy copies use .jsonl filenames even when the original was JSON or plain text. */
export function redactLegacyImportTranscript(bytes: Buffer): Buffer {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const sanitized = redactRecord(text, redactLines);
  return sanitized === text ? bytes : Buffer.from(sanitized, "utf8");
}
