/**
 * Scrubs terminal text before Brain indexes it (spec 7A-L6): API keys, tokens, credentials in URLs and
 * `key=value` secrets become `[redacted]`, and home paths lose the user name. Pure and bounded: it
 * never sees more than one committed transcript chunk at a time.
 */
const REDACTED = "[redacted]";

const PATTERNS: ReadonlyArray<[RegExp, string | ((match: string, ...groups: string[]) => string)]> = [
  // Provider keys and tokens with a known prefix.
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, REDACTED],
  // JWTs and bearer tokens.
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]{16,}=*/gi, (_m, scheme: string) => `${scheme} ${REDACTED}`],
  // Credentials inside URLs: scheme://user:password@host.
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+):[^\s@/]+@/gi, (_m, prefix: string) => `${prefix}:${REDACTED}@`],
  // key=value / key: value secrets.
  [/\b((?:[A-Za-z0-9_]*_)?(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)\s*[=:]\s*)(["']?)[^\s"']{6,}\2/gi,
    (_m, key: string, quote: string) => `${key}${quote}${REDACTED}${quote}`],
  // Home directories: the user name and anything private before the project path.
  [/(?:\/home|\/Users)\/[^\s/]+/g, "~"],
];

export function scrubSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PATTERNS) {
    out = typeof replacement === "string" ? out.replace(pattern, replacement) : out.replace(pattern, replacement as (match: string, ...groups: string[]) => string);
  }
  return out;
}
