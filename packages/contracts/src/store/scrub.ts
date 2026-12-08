import { z } from "zod/v4";

/** The five finding groups of the review screen (R-SC-6), plus personal data from the AI pass. */
export const STORE_FINDING_KINDS = ["personal", "secret", "sample", "private_file", "credential"] as const;
export const StoreFindingKindSchema = z.enum(STORE_FINDING_KINDS);
export type StoreFindingKind = z.infer<typeof StoreFindingKindSchema>;

export const StoreFindingStateSchema = z.enum(["unseen", "removed", "kept", "blocked"]);

/** R-SC-6: a finding shows its file, line, the masked before and the after; never the full value. */
export const StoreScrubFindingSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{24}$/),
  kind: StoreFindingKindSchema,
  ruleId: z.string().regex(/^[a-z0-9.-]{1,48}$/),
  file: z.string().min(1).max(512),
  line: z.number().int().min(1).max(10_000_000),
  maskedBefore: z.string().max(120),
  after: z.string().max(120),
  confidence: z.enum(["high", "medium"]),
  /** "unseen" until the creator decides; high-confidence secrets are "blocked" and cannot be kept. */
  state: StoreFindingStateSchema,
  why: z.string().max(200),
});
export type StoreScrubFinding = z.infer<typeof StoreScrubFindingSchema>;

export interface StoreScanHit {
  kind: StoreFindingKind;
  ruleId: string;
  line: number;
  /** UTF-16 offset in the scanned text. File-level notices have no text span. */
  start?: number;
  match: string;
  confidence: "high" | "medium";
  after: string;
  why: string;
}

interface Rule { id: string; kind: StoreFindingKind; confidence: "high" | "medium"; pattern: RegExp; accepts?: (match: RegExpMatchArray) => boolean; after: string; why: string }

function isHighEntropyAssignment(match: RegExpMatchArray): boolean {
  const name = match[1]!;
  const value = match[3]!;
  if (!/(?:^|[_-])(?:key|token|secret|password|credential)$/i.test(name)
      && !/[a-z0-9](?:Key|Token|Secret|Password|Credential)$/.test(name)) return false;
  const counts = new Uint16Array(128);
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    counts[code] = counts[code]! + 1;
  }
  let entropy = 0;
  for (const count of counts) {
    if (!count) continue;
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  // Hex has at most four bits per character, and short samples rarely reach that.
  return entropy > (/^[a-f0-9]+$/i.test(value) ? 3.7 : 4.0);
}

/**
 * Deterministic detectors (R-SC-2.1): the high-confidence patterns from the Sites publisher plus
 * provider key formats and private path references. Patterns are global and bounded; no rule
 * can match across more than one line.
 */
const RULES: readonly Rule[] = [
  { id: "secret.anthropic", kind: "secret", confidence: "high", pattern: /sk-ant-[A-Za-z0-9_-]{20,200}/g, after: "installer's own key", why: "An Anthropic API key. Publishing it would let anyone use it." },
  { id: "secret.openai", kind: "secret", confidence: "high", pattern: /sk-(?:proj-)?[A-Za-z0-9_-]{32,200}/g, after: "installer's own key", why: "An OpenAI API key." },
  { id: "secret.stripe", kind: "secret", confidence: "high", pattern: /(?:sk|rk)_live_[A-Za-z0-9]{16,120}/g, after: "installer's own key", why: "A live Stripe secret key." },
  { id: "secret.github", kind: "secret", confidence: "high", pattern: /gh[pousr]_[A-Za-z0-9]{30,120}/g, after: "installer's own token", why: "A GitHub token." },
  { id: "secret.slack", kind: "secret", confidence: "high", pattern: /xox[baprs]-[A-Za-z0-9-]{10,200}/g, after: "installer's own token", why: "A Slack token." },
  { id: "secret.aws", kind: "secret", confidence: "high", pattern: /AKIA[0-9A-Z]{16}/g, after: "installer's own key", why: "An AWS access key." },
  { id: "secret.google", kind: "secret", confidence: "high", pattern: /AIza[0-9A-Za-z_-]{35}/g, after: "installer's own key", why: "A Google API key." },
  { id: "secret.private-key", kind: "secret", confidence: "high", pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, after: "removed", why: "A private key." },
  { id: "secret.database-url", kind: "secret", confidence: "high", pattern: /postgres(?:ql)?:\/\/[^\s"'`]{4,300}/g, after: "removed", why: "A database connection string with credentials." },
  { id: "credential.oauth", kind: "credential", confidence: "high", pattern: /"(?:refresh_token|access_token)"\s*:\s*"[^"]{12,}"/g, after: "removed", why: "A saved sign-in token." },
  { id: "secret.assignment", kind: "secret", confidence: "medium", pattern: /(?:api[_-]?key|secret|token|password)["']?\s*[:=]\s*["'][A-Za-z0-9_\-./+]{20,200}["']/gi, after: "installer's own key", why: "A value assigned to a key, secret or password." },
  {
    id: "secret.high-entropy", kind: "secret", confidence: "medium",
    pattern: /\b([A-Za-z_][A-Za-z0-9_-]{0,63})["']?[ \t]{0,16}[:=][ \t]{0,16}(["'])([A-Za-z0-9_+/-]{32,200})={0,2}\2/g,
    accepts: isHighEntropyAssignment, after: "installer's own key",
    why: "A high-entropy value assigned to a key, token or credential.",
  },
  { id: "private.home-path", kind: "private_file", confidence: "medium", pattern: /(?:\/home\/[a-z_][a-z0-9_-]{0,31}\/[^\s"'`)]{1,200}|~\/[^\s"'`)]{1,200}|file:\/\/\/[^\s"'`)]{1,200})/g, after: "example path", why: "A path on your computer." },
  { id: "personal.email", kind: "personal", confidence: "medium", pattern: /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}/g, after: "someone@example.com", why: "An email address." },
  { id: "personal.phone", kind: "personal", confidence: "medium", pattern: /\+\d{1,3}[\s-]?\(?\d{1,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}/g, after: "+1 555 0100", why: "A phone number." },
];

// Strong hits claim their spans first, even when a new rule is added out of order.
const RULES_BY_CONFIDENCE = [...RULES].sort((a, b) => Number(b.confidence === "high") - Number(a.confidence === "high"));

const EXAMPLE_EMAIL = /@(?:example\.(?:com|org|net)|test\.com|localhost)$/i;

/** Masks a value for display: never more than 6 leading and 2 trailing characters. */
export function maskSecret(value: string): string {
  if (value.length <= 10) return `${value.slice(0, 2)}…`;
  return `${value.slice(0, 6)}…${value.slice(-2)}`;
}

/** Scans one text chunk. `lineOffset` is the line number of the chunk's first line, minus one. */
export function scanDeterministicSecrets(text: string, lineOffset = 0): (StoreScanHit & { start: number })[] {
  const hits: (StoreScanHit & { start: number })[] = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineOf = (index: number) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid]! <= index) lo = mid; else hi = mid - 1; }
    return lo + 1 + lineOffset;
  };
  const covered: [number, number][] = [];
  for (const rule of RULES_BY_CONFIDENCE) {
    rule.pattern.lastIndex = 0;
    for (const match of text.matchAll(rule.pattern)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      // One finding per span: a key already reported by a stronger rule is not reported twice.
      if (covered.some(([s, e]) => start < e && end > s)) continue;
      if (rule.accepts && !rule.accepts(match)) continue;
      if (rule.id === "personal.email" && EXAMPLE_EMAIL.test(match[0])) continue;
      covered.push([start, end]);
      hits.push({ kind: rule.kind, ruleId: rule.id, line: lineOf(start), start, match: match[0], confidence: rule.confidence, after: rule.after, why: rule.why });
      if (hits.length >= 500) return hits;
    }
  }
  return hits;
}

/** Integration credential files never belong in a listing (R-SC-2.1). */
export function isCredentialFilePath(path: string): boolean {
  return /(?:^|\/)\.matrix\/cache\//.test(path) || /(?:^|\/)(?:pipedream|oauth|token|credentials?)[\w.-]*\.json$/i.test(path);
}

/**
 * A binary file (a database, an image with metadata) is not scanned and cannot be rewritten. It is
 * never a silent pass: the check reports it, and the owner keeps it knowingly or leaves it out.
 */
export const STORE_BINARY_UNCHECKED_RULE = "binary.unchecked";

export function binaryUncheckedHit(path: string): StoreScanHit {
  return {
    kind: "private_file", ruleId: STORE_BINARY_UNCHECKED_RULE, line: 1, match: path, confidence: "medium", after: "not checked",
    why: "Not checked: binary file. Keep it only if it holds nothing personal, or leave it out.",
  };
}

/** Whether Remove can rewrite a finding out of its file. A binary file's bytes cannot be rewritten. */
export function isStoreFindingRemovable(finding: { ruleId: string }): boolean {
  return finding.ruleId !== STORE_BINARY_UNCHECKED_RULE;
}

export const STORE_SCRUB_CHUNK_BYTES = 64 * 1024;
export const STORE_SCRUB_WAVE = 8;
