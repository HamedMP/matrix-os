import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  HARNESS_LABELS,
  RUN_SHARE_MAX_STEPS,
  RunShareSnapshotSchema,
  type HarnessId,
  type RunShareSnapshot,
} from '@matrix-os/contracts/growth';
import { scrubSteps } from './run-scrub.js';

/**
 * Builds the run snapshot for "Share what it did" (spec 2793 R-SHR-1) from
 * the finished tab's terminal history: up to 20 step lines (agent markers
 * first, otherwise the last lines), test counts and files changed when the
 * output states them, all scrubbed on this computer before anyone sees them.
 */
const HISTORY_LINES = 400;
const STEP_MARKER = /^\s*(?:[●•✓✔✗✘→▸>*]|-\s|\d+\.\s|L\s)/u;
const TESTS = /(\d{1,7})\s+(?:tests?\s+)?passed(?:.{0,40}?(\d{1,7})\s+failed)?/i;
const FAILED = /(\d{1,7})\s+failed/i;
const FILES = /(\d{1,7})\s+files?\s+changed/i;
const MAX_GITCONFIG_BYTES = 64 * 1024;
const MAX_PROJECT_DIRS = 200;

export function stepsFromHistory(history: string): string[] {
  const lines = history.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim().length > 0);
  const marked = lines.filter((line) => STEP_MARKER.test(line));
  const chosen = (marked.length >= 3 ? marked : lines).slice(-RUN_SHARE_MAX_STEPS);
  return chosen.map((line) => line.replace(/^\s*(?:[●•✓✔✗✘→▸>*]|-|L)\s*/u, '').trim()).filter(Boolean);
}

export function countsFromHistory(history: string): Pick<RunShareSnapshot, 'tests' | 'filesChanged'> {
  const out: Pick<RunShareSnapshot, 'tests' | 'filesChanged'> = {};
  const tests = [...history.matchAll(new RegExp(TESTS, 'gi'))].at(-1);
  if (tests) {
    const failed = tests[2] ?? FAILED.exec(tests[0])?.[1];
    out.tests = { passed: Number(tests[1]), failed: failed ? Number(failed) : 0 };
  }
  const files = [...history.matchAll(new RegExp(FILES, 'gi'))].at(-1);
  if (files) out.filesChanged = Number(files[1]);
  return out;
}

/** Names this computer knows: the git author from ~/.gitconfig and project folder names. Bounded reads. */
export async function knownPrivateWords(homePath: string): Promise<{ knownNames: string[]; repositories: string[] }> {
  const knownNames: string[] = [];
  try {
    const config = await readFile(join(homePath, '.gitconfig'), 'utf8');
    if (config.length <= MAX_GITCONFIG_BYTES) {
      for (const match of config.matchAll(/^\s*name\s*=\s*(.{2,100})$/gim)) knownNames.push(match[1]!.trim());
    }
  } catch (error: unknown) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      console.warn('[growth] git config unreadable', error instanceof Error ? error.name : 'unknown');
    }
  }
  const repositories: string[] = [];
  for (const folder of ['projects', 'code', 'src']) {
    try {
      const entries = await readdir(join(homePath, folder), { withFileTypes: true });
      for (const entry of entries.slice(0, MAX_PROJECT_DIRS)) if (entry.isDirectory()) repositories.push(entry.name);
    } catch (error: unknown) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.warn('[growth] project folders unreadable', error instanceof Error ? error.name : 'unknown');
      }
    }
  }
  return { knownNames, repositories };
}

export function buildRunSnapshot(input: {
  history: string; harness: HarnessId | null; durationSeconds: number | null;
  knownNames: readonly string[]; repositories: readonly string[];
}): RunShareSnapshot | null {
  const { steps, removals } = scrubSteps(stepsFromHistory(input.history), { knownNames: input.knownNames, repositories: input.repositories });
  if (steps.length === 0) return null;
  const harness = input.harness ?? 'other';
  const parsed = RunShareSnapshotSchema.safeParse({
    title: `${HARNESS_LABELS[harness]} finished a task`,
    harness,
    outcome: 'completed',
    durationSeconds: input.durationSeconds ?? 0,
    steps,
    ...countsFromHistory(input.history),
    removals,
  });
  return parsed.success ? parsed.data : null;
}
