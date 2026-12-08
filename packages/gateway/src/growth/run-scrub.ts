import {
  REMOVAL_KINDS,
  REMOVAL_PLACEHOLDERS,
  RUN_SHARE_MAX_STEP_CHARS,
  type RemovalKind,
  type RemovalSummary,
} from '@matrix-os/contracts/growth';

/**
 * Run share scrubber (spec 2793 R-SHR-1). Every removal leaves a typed
 * placeholder and is counted, so the review can say "3 paths, 1 repository,
 * 2 names". Order matters: secrets and emails go before hosts and paths, so a
 * token inside a URL is counted as a secret. Material with Google or Drive
 * markers is refused outright, never scrubbed (the restricted-data rule).
 */
export class RestrictedMaterialError extends Error {
  constructor() { super('restricted material'); this.name = 'RestrictedMaterialError'; }
}

const RESTRICTED = /\b(?:gmail|google\s*drive|drive\.google\.com|docs\.google\.com|googleapis\.com\/(?:gmail|drive))\b/i;

const RULES: Array<[RemovalKind, RegExp]> = [
  // Secrets: provider-shaped keys, bearer values, long hex or base64 blobs.
  ['token', /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b|\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}\b|\bxox[abposr]-[A-Za-z0-9-]{10,}\b|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|(?:bearer|token|key|secret|password)[=:\s]+[^\s'"\]]{8,}|\b[a-f0-9]{32,}\b|\b[A-Za-z0-9+/]{40,}={0,2}/gi],
  // Repositories: git remotes and owner/repo slugs on code hosts.
  ['repository', /\bgit@[A-Za-z0-9.-]+:[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\.git)?|\bhttps?:\/\/(?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+[^\s]*/gi],
  ['email', /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g],
  ['ip', /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b|\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi],
  // Paths: absolute and home-relative; Windows drives.
  ['path', /(?:~|\/(?:home|Users|root|tmp|var|opt|srv|etc|mnt|workspace|private))(?:\/[^\s'"`:,;)]+)+|\b[A-Z]:\\[^\s'"`]+/g],
  // Hosts: URLs and dotted host names with a known top-level domain.
  ['host', /\bhttps?:\/\/[^\s'"`)]+|\b(?:[a-z0-9-]{1,63}\.)+(?:com|net|org|io|dev|app|cloud|internal|local|ai|co|page)\b/gi],
];

export interface ScrubResult {
  text: string;
  removals: RemovalSummary;
}

export function emptyRemovals(): RemovalSummary {
  return Object.fromEntries(REMOVAL_KINDS.map((kind) => [kind, 0])) as RemovalSummary;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scrubs one text. `knownNames` are people known to this computer (git
 * authors, contacts, org members) and the owner's repository names; each is
 * matched as a whole word, case-insensitively, and bounded.
 */
export function scrubText(input: string, options: { knownNames?: readonly string[]; repositories?: readonly string[] } = {}, into: RemovalSummary = emptyRemovals()): ScrubResult {
  if (RESTRICTED.test(input)) throw new RestrictedMaterialError();
  let text = input;
  for (const [kind, pattern] of RULES) {
    text = text.replace(pattern, () => {
      into[kind] += 1;
      return REMOVAL_PLACEHOLDERS[kind];
    });
  }
  const lists: Array<[RemovalKind, readonly string[]]> = [
    ['repository', options.repositories ?? []], ['name', options.knownNames ?? []],
  ];
  for (const [kind, values] of lists) {
    for (const value of values.slice(0, 500)) {
      const trimmed = value.trim();
      if (trimmed.length < 3 || trimmed.length > 100) continue;
      const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(trimmed)}(?![A-Za-z0-9])`, 'gi');
      text = text.replace(pattern, () => {
        into[kind] += 1;
        return REMOVAL_PLACEHOLDERS[kind];
      });
    }
  }
  return { text, removals: into };
}

/** Scrubs a run's steps: control characters stripped, each step bounded to 280 characters. */
export function scrubSteps(steps: readonly string[], options: Parameters<typeof scrubText>[1] = {}): { steps: string[]; removals: RemovalSummary } {
  const removals = emptyRemovals();
  const out: string[] = [];
  for (const raw of steps) {
    // eslint-disable-next-line no-control-regex
    const clean = raw.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
    if (!clean) continue;
    const { text } = scrubText(clean, options, removals);
    out.push(text.length > RUN_SHARE_MAX_STEP_CHARS ? `${text.slice(0, RUN_SHARE_MAX_STEP_CHARS - 1)}…` : text);
  }
  return { steps: out, removals };
}
