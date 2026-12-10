import type { ProjectCi, ProjectTestsState } from "@matrix-os/contracts/agents-orchestration";

/** DESIGN FIXTURE (dev builds, `?fixture=figma` only): the Tests & CI tab drawn in Figma 83.8 `3246:205068`. */
const start = "2026-12-10T09:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(start) + seconds * 1000).toISOString();

export const FIGMA_TESTS: ProjectTestsState = {
  command: ["pnpm", "exec", "vitest", "run"],
  latest: {
    id: "00000000-0000-4000-8000-000000000083",
    state: "done",
    failedOnly: false,
    command: ["pnpm", "exec", "vitest", "run"],
    framework: "vitest",
    startedAt: at(0),
    finishedAt: at(41),
    exitCode: 1,
    passed: 214,
    failed: 2,
    failures: [
      { file: "tests/gateway/terminal/attach.test.ts", name: "attach.test.ts › resumes after close", message: "expected 200, got 500 · 1.2 s", line: 43 },
      { file: "tests/gateway/terminal/events.test.ts", name: "events.test.ts › replays missed events", message: "timeout 5 s", line: 88 },
    ],
    moreFailures: 0,
    passedFiles: [{ file: "tests/gateway/terminal/reconnect.test.ts", tests: 18, durationMs: 800 }],
  },
};

export function figmaCi(now = Date.now()): ProjectCi {
  return {
    state: "ok",
    pr: { number: 3761, url: "https://github.com/matrix-os/fixture/pull/3761" },
    checks: [
      { name: "build", state: "passed", startedAt: at(0), completedAt: at(72), url: null },
      { name: "unit", state: "failed", startedAt: at(0), completedAt: at(161), url: null },
      { name: "e2e", state: "running", startedAt: new Date(now - 4 * 60_000).toISOString(), completedAt: null, url: null },
    ],
  };
}
