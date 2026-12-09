import type { CheckState } from "./model";

/** DESIGN FIXTURE (dev builds, `?fixture=figma` only): the checks drawn in Figma 3h.3 `3095:49976`. */
export const FIGMA_CHECKS: Array<{ name: string; state: CheckState; meta: string }> = [
  { name: "typecheck", state: "passed", meta: "42s" },
  { name: "pattern scan", state: "passed", meta: "18s" },
  { name: "unit · gateway", state: "failed", meta: "2 failed · 2m 41s" },
  { name: "shell production build", state: "running", meta: "running" },
  { name: "unit · shell", state: "passed", meta: "1m 58s" },
];

export const FIGMA_FAILURE = {
  file: "tests/gateway/terminal/reconnect.test.ts",
  body: "  › reconnects after close (2 of 9)\n  expected \"open\" received \"closing\"\n  at reconnect.ts:43",
};
