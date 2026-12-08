import type { HarnessId } from '@matrix-os/contracts/growth';

/**
 * R-ACT-2: the harness behind a terminal tab, from the names the agent
 * launcher and detection cache give tabs (`OpenCode`, `Claude Code`, `codex`,
 * `pi`, `Hermes`, `Antigravity`/`agy`). Anything else is `other`.
 */
const RULES: Array<[RegExp, HarnessId]> = [
  [/\bopen\s*code\b|\bopencode\b/i, 'opencode'],
  [/\bclaude(?:[\s-]*code)?\b/i, 'claude'],
  [/\bcodex\b/i, 'codex'],
  [/\bhermes\b/i, 'hermes'],
  [/\bantigravity\b|\bagy\b/i, 'antigravity'],
  [/(?:^|[\s:/_-])pi(?:$|[\s:/_-])/i, 'pi'],
];

export function harnessFromTabName(name: string | undefined): HarnessId {
  if (!name) return 'other';
  const bounded = name.slice(0, 120);
  for (const [pattern, harness] of RULES) if (pattern.test(bounded)) return harness;
  return 'other';
}
