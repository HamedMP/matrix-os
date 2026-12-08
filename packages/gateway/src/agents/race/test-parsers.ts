/**
 * Test-result parsers for race entries (spec 2782 RAC-4): vitest, jest, bun test and
 * pytest. Anything else is null, and the race shows the exit code only.
 */
export interface TestCounts { passed: number; total: number }

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

function count(text: string, pattern: RegExp): number {
  const match = text.match(pattern);
  return match ? Number.parseInt(match[1]!, 10) : 0;
}

/** vitest: " Tests  12 passed | 1 failed | 2 skipped (15)" */
function vitest(text: string): TestCounts | null {
  const line = text.split("\n").reverse().find((entry) => /^\s*Tests\s+.*\(\d+\)\s*$/.test(entry));
  if (!line) return null;
  const total = count(line, /\((\d+)\)/);
  return { passed: count(line, /(\d+) passed/), total };
}

/** jest: "Tests:       1 failed, 12 passed, 13 total" */
function jest(text: string): TestCounts | null {
  const line = text.split("\n").reverse().find((entry) => /^\s*Tests:\s+.*\d+ total/.test(entry));
  if (!line) return null;
  return { passed: count(line, /(\d+) passed/), total: count(line, /(\d+) total/) };
}

/** bun test: " 12 pass" / " 1 fail" lines near "Ran 13 tests across" */
function bun(text: string): TestCounts | null {
  if (!/Ran \d+ tests? across/.test(text)) return null;
  const passed = count(text, /^\s*(\d+) pass\s*$/m);
  const failed = count(text, /^\s*(\d+) fail\s*$/m);
  return { passed, total: count(text, /Ran (\d+) tests?/) || passed + failed };
}

/** pytest: "==== 12 passed, 1 failed, 2 skipped in 0.52s ====" */
function pytest(text: string): TestCounts | null {
  const line = text.split("\n").reverse().find((entry) => /=+ .*(passed|failed|error).* in [\d.]+s/.test(entry));
  if (!line) return null;
  const passed = count(line, /(\d+) passed/);
  const failed = count(line, /(\d+) failed/);
  const errors = count(line, /(\d+) errors?/);
  // Skipped and expected-failure tests count in the total, as vitest's "(15)" does.
  const others = count(line, /(\d+) skipped/) + count(line, /(\d+) xfailed/) + count(line, /(\d+) xpassed/);
  return { passed, total: passed + failed + errors + others };
}

export function parseTestOutput(raw: string): TestCounts | null {
  const text = raw.replace(ANSI, "");
  for (const parser of [vitest, jest, bun, pytest]) {
    const result = parser(text);
    // Vacuous truth: zero tests is not a result to compare.
    if (result && result.total > 0 && result.passed <= result.total) return result;
  }
  return null;
}
