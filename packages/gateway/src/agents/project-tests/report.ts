import { PROJECT_TEST_MAX_FAILURES, PROJECT_TEST_MAX_FILES, type ProjectTestFailure, type ProjectTestFile } from "@matrix-os/contracts/agents-orchestration";

/**
 * Reads a test run's output (Tests & CI, Figma 83.8): counts, each failure with its
 * file, line and a generic message, and passed files. vitest, jest, bun test, pytest;
 * anything else has null counts, so the tab never claims "0 failed".
 */
export type TestFramework = "vitest" | "jest" | "bun" | "pytest";
export interface TestReport {
  framework: TestFramework | null;
  passed: number | null;
  failed: number | null;
  failures: ProjectTestFailure[];
  moreFailures: number;
  passedFiles: ProjectTestFile[];
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const num = (text: string, pattern: RegExp) => {
  const match = text.match(pattern);
  return match ? Number.parseInt(match[1]!, 10) : 0;
};
const lastLine = (lines: string[], pattern: RegExp) => [...lines].reverse().find((line) => pattern.test(line));

function failure(file: string | null, name: string, message: string | null, line: number | null): ProjectTestFailure {
  return {
    file: file ? clip(file, 1024) : null,
    name: clip(name.trim(), 512) || "(unnamed test)",
    message: message ? clip(message.trim(), 512) : null,
    line: line && line > 0 ? line : null,
  };
}

/** The first non-empty line after `index`, before any line matching `stop`. */
function firstMessage(lines: string[], index: number, stop: RegExp): string | null {
  for (let at = index + 1; at < lines.length && at < index + 40; at += 1) {
    const line = lines[at]!;
    if (stop.test(line)) return null;
    if (line.trim()) return line.trim();
  }
  return null;
}

/** The line number of `file` in a stack or code frame after `index`. */
function lineOf(lines: string[], index: number, file: string | null, stop: RegExp): number | null {
  if (!file) return null;
  for (let at = index + 1; at < lines.length && at < index + 80; at += 1) {
    const line = lines[at]!;
    if (stop.test(line)) return null;
    for (const match of line.matchAll(/([^\s()]+):(\d+):\d+/g)) {
      const path = match[1]!;
      if (path === file || path.endsWith(`/${file}`)) return Number.parseInt(match[2]!, 10);
    }
  }
  return null;
}

function vitest(lines: string[]): Omit<TestReport, "moreFailures"> | null {
  const summary = lastLine(lines, /^\s*Tests\s+.*\(\d+\)\s*$/);
  if (!summary) return null;
  const stop = /^\s*FAIL\s|^\s*⎯/;
  const failures: ProjectTestFailure[] = [];
  lines.forEach((line, index) => {
    const loadFailure = line.match(/^\s*FAIL\s+(\S+)\s+\[\s*\S+\s*\]\s*$/);
    if (loadFailure) {
      failures.push(failure(loadFailure[1]!, "(file failed to load)", firstMessage(lines, index, stop), null));
      return;
    }
    const match = line.match(/^\s*FAIL\s+(\S+)\s+>\s+(.+)$/);
    if (!match) return;
    failures.push(failure(match[1]!, match[2]!, firstMessage(lines, index, stop), lineOf(lines, index, match[1]!, stop)));
  });
  const passedFiles = lines.flatMap((line) => {
    const match = line.match(/^\s*✓\s+(\S+)\s+\((\d+) tests?\)(?:\s+(\d+)ms)?\s*$/);
    return match ? [{ file: clip(match[1]!, 1024), tests: Number.parseInt(match[2]!, 10), durationMs: match[3] ? Number.parseInt(match[3], 10) : null }] : [];
  });
  return { framework: "vitest", passed: num(summary, /(\d+) passed/), failed: num(summary, /(\d+) failed/), failures, passedFiles };
}

function jest(lines: string[]): Omit<TestReport, "moreFailures"> | null {
  const summary = lastLine(lines, /^\s*Tests:\s+.*\d+ total/);
  if (!summary) return null;
  const stop = /^\s*●\s|^(?:PASS|FAIL)\s/;
  const failures: ProjectTestFailure[] = [];
  let file: string | null = null;
  lines.forEach((line, index) => {
    const header = line.match(/^(?:PASS|FAIL)\s+(\S+)/);
    if (header) { file = header[1]!; return; }
    const match = line.match(/^\s*●\s+(.+)$/);
    if (!match) return;
    failures.push(failure(file, match[1]!, firstMessage(lines, index, stop), lineOf(lines, index, file, stop)));
  });
  return { framework: "jest", passed: num(summary, /(\d+) passed/), failed: num(summary, /(\d+) failed/), failures, passedFiles: [] };
}

function bun(lines: string[]): Omit<TestReport, "moreFailures"> | null {
  if (!lines.some((line) => /Ran \d+ tests? across/.test(line))) return null;
  const failures: ProjectTestFailure[] = [];
  let file: string | null = null;
  let since = 0;
  lines.forEach((line, index) => {
    const header = line.match(/^(\S+\.[cm]?[jt]sx?):\s*$/);
    if (header) { file = header[1]!; since = index; return; }
    if (/^\(pass\)\s/.test(line) || /^\(skip\)\s/.test(line)) { since = index; return; }
    const match = line.match(/^\(fail\)\s+(.+?)(?:\s+\[[\d.]+m?s\])?\s*$/);
    if (!match) return;
    const output = lines.slice(since + 1, index);
    const message = output.find((entry) => entry.trim())?.trim() ?? null;
    const stop = /^\((?:pass|fail|skip)\)\s/;
    failures.push(failure(file, match[1]!, message, lineOf(lines, since, file, stop)));
    since = index;
  });
  const text = lines.join("\n");
  return { framework: "bun", passed: num(text, /^\s*(\d+) pass\s*$/m), failed: num(text, /^\s*(\d+) fail\s*$/m), failures, passedFiles: [] };
}

function pytest(lines: string[]): Omit<TestReport, "moreFailures"> | null {
  const summary = lastLine(lines, /=+ .*(passed|failed|error).* in [\d.]+s/);
  if (!summary) return null;
  const failures = lines.flatMap((line) => {
    const match = line.match(/^(?:FAILED|ERROR)\s+([^\s:]+)::(\S+)(?:\s+-\s+(.*))?$/);
    return match ? [failure(match[1]!, match[2]!, match[3] ?? null, null)] : [];
  });
  return { framework: "pytest", passed: num(summary, /(\d+) passed/), failed: num(summary, /(\d+) failed/) + num(summary, /(\d+) errors?/), failures, passedFiles: [] };
}

/** Failures remembered for "Re-run failed", beyond the 50 a run shows. */
export const MAX_REMEMBERED_FAILURES = 2_000;

/** The report as shown (failures capped at 50) plus every parsed failure, for "Re-run failed". */
export function parseTestRun(raw: string): { report: TestReport; allFailures: ProjectTestFailure[] } {
  const lines = raw.replace(ANSI, "").replace(/\r/g, "").split("\n");
  for (const parse of [vitest, jest, bun, pytest]) {
    const report = parse(lines);
    if (!report) continue;
    const ran = (report.passed ?? 0) + (report.failed ?? 0);
    for (const { message } of report.failures.slice(0, PROJECT_TEST_MAX_FAILURES)) {
      if (message) console.warn("[agents] project test diagnostic:", JSON.stringify(message));
    }
    const allFailures = report.failures.slice(0, MAX_REMEMBERED_FAILURES).map((failure) => ({
      ...failure,
      message: failure.name === "(file failed to load)" ? "Test file could not be loaded." : "Test failed.",
    }));
    const kept = allFailures.slice(0, PROJECT_TEST_MAX_FAILURES);
    return {
      report: {
        framework: report.framework,
        // Vacuous truth: a run with no tests has no counts.
        passed: ran > 0 ? report.passed : null,
        failed: ran > 0 ? report.failed : null,
        failures: kept,
        moreFailures: Math.max(0, Math.max(report.failures.length, report.failed ?? 0) - kept.length),
        passedFiles: report.passedFiles.slice(0, PROJECT_TEST_MAX_FILES),
      },
      allFailures,
    };
  }
  return { report: { framework: null, passed: null, failed: null, failures: [], moreFailures: 0, passedFiles: [] }, allFailures: [] };
}

export function parseTestReport(raw: string): TestReport {
  return parseTestRun(raw).report;
}
