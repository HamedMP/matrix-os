import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { collaborationPostgresFiles, runCollaborationPostgres } from "../../scripts/ci/collaboration-postgres.mjs";
import { selectShard } from "../../scripts/ci/postgres-shard.mjs";
import { REMAINING_POSTGRES_FILES, runRemainingPostgres } from "../../scripts/ci/remaining-postgres.mjs";

type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> };
type Job = { strategy: { "fail-fast": boolean; matrix: Record<string, Array<string | number>> }; steps: Step[] };
const jobs = (parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, Job> }).jobs;
const directories: string[] = [];
afterEach(() => directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true })));

// Records each batch and writes the passing report the runner expects.
function recorder() {
  const batches: string[][] = [];
  const execute = (_command: string, args: string[]) => {
    const files = args.filter(arg => /^tests\/.*\.(?:test|integration)\.tsx?$/.test(arg));
    batches.push(files);
    const report = args.find(arg => arg.startsWith("--outputFile.json="))!.slice("--outputFile.json=".length);
    writeFileSync(report, JSON.stringify({ success: true, numTotalTests: files.length, numPassedTests: files.length, numFailedTests: 0, numPendingTests: 0,
      testResults: files.map(file => ({ name: join(process.cwd(), file), assertionResults: [{ status: "passed" }] })) }));
    return { status: 0 };
  };
  return { batches, execute };
}
function output() {
  const directory = mkdtempSync(join(tmpdir(), "postgres-shard-")); directories.push(directory);
  mkdirSync(directory, { recursive: true }); return directory;
}
const env = { MATRIX_TEST_POSTGRES_URL: "postgresql://matrix_test:matrix_test@127.0.0.1:5432/matrix_test" };

describe("PostgreSQL shards", () => {
  it("covers every batch exactly once across shards", () => {
    const batches = Array.from({ length: 13 }, (_, index) => index);
    for (const count of [1, 2, 3]) {
      const selected = Array.from({ length: count }, (_, index) => selectShard(batches, `${index + 1}/${count}`)).flat();
      expect(selected.toSorted((a, b) => a - b)).toEqual(batches);
    }
    expect(selectShard(batches, undefined)).toEqual(batches);
  });
  it.each(["", "0/2", "3/2", "1", "1/2/3", "a/b", "/", "1/"])("rejects the shard %j", value => {
    expect(() => selectShard([1, 2, 3], value)).toThrow("POSTGRES_SHARD");
  });
  it("fails a shard that would run nothing", () => {
    expect(() => selectShard([1], "2/2")).toThrow("selects no");
  });

  it("runs every collaboration suite once across the workflow's shards", () => {
    const { shard } = jobs["collaboration-postgres"].strategy.matrix;
    expect(shard).toEqual(shard.map((_, index) => index + 1));
    const step = jobs["collaboration-postgres"].steps.find(candidate => candidate.run === "node scripts/ci/collaboration-postgres.mjs");
    expect(step?.env?.POSTGRES_SHARD).toBe("${{ matrix.shard }}/${{ strategy.job-total }}");
    const run = recorder();
    for (const index of shard) {
      expect(runCollaborationPostgres(process.cwd(), { ...env, POSTGRES_SHARD: `${index}/${shard.length}` }, run.execute as never, output())).toBe(0);
    }
    expect(run.batches.flat().toSorted()).toEqual(collaborationPostgresFiles(process.cwd()));
  });
  it("runs every remaining suite once across the workflow's shards", () => {
    const parts = jobs["funded-postgres"].strategy.matrix.part.filter(part => String(part).startsWith("remaining-"));
    expect(parts).toEqual(["remaining-1", "remaining-2"]);
    const step = jobs["funded-postgres"].steps.find(candidate => candidate.run === "node scripts/ci/remaining-postgres.mjs");
    expect(step?.env?.POSTGRES_SHARD).toBe("${{ matrix.part == 'remaining-1' && '1/2' || '2/2' }}");
    const run = recorder();
    for (const shard of ["1/2", "2/2"]) {
      expect(runRemainingPostgres(process.cwd(), { ...env, POSTGRES_SHARD: shard }, run.execute as never, output())).toBe(0);
    }
    expect(run.batches.flat().toSorted()).toEqual([...REMAINING_POSTGRES_FILES].toSorted());
  }, 90_000); // Each run scans every test file in the repository for real-database use.
  it("runs both halves of the routine CLI suites", () => {
    const routine = jobs["routine-postgres"];
    expect(routine.strategy.matrix.part).toEqual(["lifecycle", "cli-1", "cli-2"]);
    const step = routine.steps.find(candidate => candidate.run?.includes("vitest.routine-cli-integration.config.ts"));
    expect(step?.if).toBe("startsWith(matrix.part, 'cli-')");
    expect(step?.run).toContain('--shard="$ROUTINE_CLI_SHARD"');
    expect(step?.env?.ROUTINE_CLI_SHARD).toBe("${{ matrix.part == 'cli-1' && '1/2' || '2/2' }}");
  });

  it.each(["funded-postgres", "routine-postgres"])("assigns every %s test step to a part in the matrix", id => {
    const { matrix, "fail-fast": failFast } = jobs[id].strategy;
    expect(failFast).toBe(false);
    const tests = jobs[id].steps.slice(jobs[id].steps.findIndex(step => step.run === "bun run test:prepare") + 1);
    const used = new Set<string>();
    for (const step of tests) {
      const part = step.if?.match(/matrix\.part == '([a-z0-9-]+)'/)?.[1];
      const prefix = step.if?.match(/startsWith\(matrix\.part, '([a-z-]+)'\)/)?.[1];
      const parts = matrix.part.map(String).filter(name => name === part || (prefix !== undefined && name.startsWith(prefix)));
      expect(parts.length, step.name).toBeGreaterThan(0);
      parts.forEach(name => used.add(name));
    }
    expect([...used].toSorted()).toEqual(matrix.part.map(String).toSorted());
  });
});
