// The last gate before text written by an agent run can reach a stuck user.
// Any rule that matches discards the whole message (fail closed): partial
// redaction could still leave a leak or a phishing lure readable.

export const USER_MESSAGE_MAX_CHARS = 600;

const PROVIDER =
  /\b(anthropic|openai|clerk|stripe|hetzner|hcloud|cloudflare|postgres(?:ql)?|google|gcp|posthog|loki|grafana|vercel|neon)\b/i;
// The one link form allowed: https, the exact app host, an optional plain
// path, no userinfo, port, query or fragment, ending at whitespace, the end,
// or sentence punctuation followed by one of those.
const ALLOWED_URL = /https:\/\/app\.matrix-os\.com(?:\/[A-Za-z0-9_\/-]*)?(?=[.,;:!?)]*(?:\s|$))/g;
const ANY_SCHEME_URL = /\b[a-z][a-z0-9+.-]*:\/\//i;
// A host-shaped token: labels joined by dots, ending in a label that starts
// with a letter and has two or more characters (so "e.g." and "1.5" pass).
const DOMAIN = /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+\b/i;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const IPV6 = /\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){3,7}\b/i;
const UNIX_PATH = /\/[^\s/]+\//;
const WINDOWS_PATH = /\\[^\s\\]+\\/;
const HOME_PATH = /~\//;
const STACK_FRAME = /\bat\s+\S+\s+\([^)]*:\d+(?::\d+)?\)/;
const ERROR_PREFIX = /[A-Za-z]*Error:/;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const MARKDOWN_LINK = /!?\[[^\]]*\]\([^)]*\)/;
const HTML_TAG = /<\/?[a-z!][^>]*>/i;
const SECRETS = [
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/,
  /\bgithub_pat_[A-Za-z0-9_]{16,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{8,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /\b[0-9a-f]{32,}\b/i,
  /[A-Za-z0-9+\/_-]{32,}={0,2}/,
];

// Ruling R22: user messages are English-only. After NFKC only printable
// ASCII, newline and these typographic characters may appear: ’ ‘ “ ” – — …
// An allowlist closes every look-alike dot, invisible, combining and
// homoglyph trick at once, which a denylist cannot.
const ALLOWED_CHARS = /^[\x20-\x7E\n\u2018\u2019\u201C\u201D\u2013\u2014\u2026]*$/;

/**
 * The NFKC-normalized, trimmed message when it is safe to show a user,
 * otherwise null. Checks run on the normalized text, which is what to send.
 */
export function assertSafeUserMessage(text: string): string | null {
  const trimmed = text.normalize("NFKC").trim();
  if (trimmed.length === 0 || trimmed.length > USER_MESSAGE_MAX_CHARS) return null;
  if (!ALLOWED_CHARS.test(trimmed)) return null;
  if (PROVIDER.test(trimmed) || EMAIL.test(trimmed) || MARKDOWN_LINK.test(trimmed) || HTML_TAG.test(trimmed)) return null;
  if (STACK_FRAME.test(trimmed) || ERROR_PREFIX.test(trimmed)) return null;
  if (SECRETS.some(pattern => pattern.test(trimmed))) return null;
  // Allowed links legitimately contain a host and slashes, so every other
  // check runs on the text with them removed; any URL or host left is foreign.
  const rest = trimmed.replace(ALLOWED_URL, " ");
  if (ANY_SCHEME_URL.test(rest) || DOMAIN.test(rest) || IPV4.test(rest) || IPV6.test(rest)) return null;
  if (UNIX_PATH.test(rest) || WINDOWS_PATH.test(rest) || HOME_PATH.test(rest)) return null;
  return trimmed;
}

const REDACTED = "[redacted]";
// Whole whitespace-delimited tokens, so a partly matched secret or path
// cannot leave a readable remainder.
const REDACT_PATTERNS = [
  ...SECRETS,
  EMAIL,
  /\S*\b[a-z][a-z0-9+.-]*:\/\/\S*/i,
  /\S*\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+\b\/\S*/i,
  IPV4,
  IPV6,
  /\S*\/[^\s/]+\/\S*/,
  /\S*\\[^\s\\]+\\\S*/,
  /\S*~\/\S*/,
].map(pattern => new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`));

/**
 * Model text for the internal Slack case, with secrets, emails, links, hosts
 * with paths, IP addresses and file paths replaced by "[redacted]". Unlike a
 * user message the diagnosis is still useful with gaps, so it is redacted
 * rather than discarded.
 */
export function redactSensitive(text: string): string {
  return REDACT_PATTERNS.reduce((out, pattern) => out.replace(pattern, REDACTED), text.normalize("NFKC"));
}
