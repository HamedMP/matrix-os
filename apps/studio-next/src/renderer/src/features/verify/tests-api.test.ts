import { describe, expect, it } from "vitest";
import { checkMeta, duration, repoRelative, runSummary } from "./tests-api";

const run = (patch: Record<string, unknown>) => ({
  id: "00000000-0000-4000-8000-000000000001", state: "done", failedOnly: false, command: [], framework: "vitest",
  startedAt: "2026-12-10T09:00:00.000Z", finishedAt: null, exitCode: 0, passed: 214, failed: 2, failures: [], moreFailures: 0, passedFiles: [],
  ...patch,
}) as never;

describe("Tests & CI labels", () => {
  it("summarises a run and never says 0 failed when the output wasn't understood", () => {
    expect(runSummary(run({}))).toBe("214 passed, 2 failed");
    expect(runSummary(run({ failed: 0 }))).toBe("214 passed");
    expect(runSummary(run({ passed: null, failed: null, exitCode: 1 }))).toBe("exit 1");
    expect(runSummary(run({ state: "running" }))).toBe("running…");
  });

  it("formats durations the way 83.8 does", () => {
    expect(duration(800)).toBe("0.8 s");
    expect(duration(42_000)).toBe("42s");
    expect(duration(72_000)).toBe("1m 12s");
    expect(duration(null)).toBe("");
  });

  it("gives each check its meta", () => {
    const now = Date.parse("2026-12-10T09:10:00.000Z");
    const base = { name: "x", url: null };
    expect(checkMeta({ ...base, state: "passed", startedAt: "2026-12-10T09:00:00.000Z", completedAt: "2026-12-10T09:01:12.000Z" }, now)).toBe("1m 12s");
    expect(checkMeta({ ...base, state: "running", startedAt: "2026-12-10T09:06:00.000Z", completedAt: null }, now)).toBe("running · 4 min");
    expect(checkMeta({ ...base, state: "pending", startedAt: null, completedAt: null }, now)).toBe("queued");
  });

  it("only sends repo-relative failure paths to agents", () => {
    expect(repoRelative("/h/p/repo/tests/a.test.ts", "/h/p/repo")).toBe("tests/a.test.ts");
    expect(repoRelative("./tests/a.test.ts", "/h/p/repo")).toBe("tests/a.test.ts");
    expect(repoRelative("/etc/passwd", "/h/p/repo")).toBeNull();
    expect(repoRelative("../x.ts", "/h/p/repo")).toBeNull();
    expect(repoRelative(null, "/h/p/repo")).toBeNull();
  });
});
