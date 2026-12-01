import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  FactoryDefinitionSchema, RestoreFactoryFileBodySchema, RoleTemplateSchema, isConventionalCommitTitle, renderFactoryPrTemplate, validateFactoryGraph,
  type FactoryDefinition,
} from "@matrix-os/contracts/factory";
import { SPEC_ENGINEER_FRONT_MATTER, SPEC_FACTORY_YAML } from "./fixtures.js";

const specFactory = () => parse(SPEC_FACTORY_YAML) as Record<string, unknown>;
const parseFactory = (value: unknown) => FactoryDefinitionSchema.parse(value);
const withStages = (stages: unknown[]): FactoryDefinition => parseFactory({ ...specFactory(), stages });

describe("factory definition files", () => {
  it("parses the spec example with stage kinds resolved from ids and no graph issues", () => {
    const def = parseFactory(specFactory());
    expect(def.stages.map((stage) => stage.kind)).toEqual(["implement", "review", "checks", "ship"]);
    expect(def.stages[1]).toMatchObject({ gate: "findings_only", maxRounds: 3, fixRole: "engineer" });
    expect(def.pr.title).toBe("{type}({scope}): {summary}");
    expect(validateFactoryGraph(def)).toEqual([]);
  });

  it("rejects unknown keys at the top level and inside stages", () => {
    expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), autoMerge: true }).success).toBe(false);
    const stages = (specFactory().stages as Array<Record<string, unknown>>).map((stage, i) => (i === 0 ? { ...stage, shell: "rm -rf /" } : stage));
    expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), stages }).success).toBe(false);
  });

  it("rejects fields that do not belong to a stage kind and missing required ones", () => {
    const result = FactoryDefinitionSchema.safeParse({ ...specFactory(), stages: [{ id: "implement", command: "make" }, { id: "ship", approval: "merge" }] });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path.join("."))).toEqual(expect.arrayContaining(["stages.0.role", "stages.0.command"]));
  });

  it("parses triage but reports stage_not_available", () => {
    const def = withStages([{ id: "triage", role: "engineer", next: "implement" }, { id: "implement", role: "engineer", next: "ship" }, { id: "ship", approval: "merge" }]);
    expect(validateFactoryGraph(def)).toEqual([expect.objectContaining({ code: "stage_not_available", path: ["stages", 0, "kind"] })]);
  });

  it("reports a next to a missing stage", () => {
    const def = withStages([{ id: "implement", role: "engineer", next: "reveiw" }, { id: "ship", approval: "merge" }]);
    expect(validateFactoryGraph(def)).toEqual([expect.objectContaining({ code: "unknown_target", path: ["stages", 0, "next"] })]);
  });

  it("reports an unreachable ship", () => {
    const def = withStages([{ id: "implement", role: "engineer", next: "stop" }, { id: "ship", approval: "merge" }]);
    expect(validateFactoryGraph(def)).toEqual([expect.objectContaining({ code: "ship_unreachable", path: ["stages", 1] })]);
    const dangling = withStages([{ id: "implement", role: "engineer" }, { id: "ship", approval: "merge" }]);
    expect(validateFactoryGraph(dangling).map((issue) => issue.code)).toContain("ship_unreachable");
  });

  it("reports an unbounded cycle through next but allows bounded onFailure loops", () => {
    const def = withStages([
      { id: "implement", role: "engineer", next: "review" },
      { id: "review", role: "reviewer", fixRole: "engineer", next: "implement" },
      { id: "ship", approval: "merge" },
    ]);
    expect(validateFactoryGraph(def).map((issue) => issue.code)).toContain("unbounded_cycle");
    expect(validateFactoryGraph(parseFactory(specFactory()))).toEqual([]);
  });

  it("reports a next cycle on a stage reached only through onFailure", () => {
    const def = withStages([
      { id: "implement", role: "engineer", next: "checks" },
      { id: "checks", command: "make test", onFailure: { goto: "repair", maxTimes: 2 }, next: "ship" },
      { id: "repair", kind: "implement", role: "engineer", next: "repair" },
      { id: "ship", approval: "merge" },
    ]);
    expect(validateFactoryGraph(def)).toEqual([expect.objectContaining({ code: "unbounded_cycle", path: ["stages", 2, "id"] })]);
    const bounded = withStages([
      { id: "implement", role: "engineer", next: "checks" },
      { id: "checks", command: "make test", onFailure: { goto: "repair", maxTimes: 2 }, next: "ship" },
      { id: "repair", kind: "implement", role: "engineer", next: "checks" },
      { id: "ship", approval: "merge" },
    ]);
    expect(validateFactoryGraph(bounded)).toEqual([]);
  });

  it("requires next on a recovery stage so a repair cannot end the run before checks and ship", () => {
    const def = withStages([
      { id: "implement", role: "engineer", next: "checks" },
      { id: "checks", command: "make test", onFailure: { goto: "repair", maxTimes: 2 }, next: "ship" },
      { id: "repair", kind: "implement", role: "engineer" },
      { id: "ship", approval: "merge" },
    ]);
    expect(validateFactoryGraph(def)).toEqual([expect.objectContaining({ code: "ship_unreachable", path: ["stages", 2, "next"] })]);
    const explicitStop = withStages([
      { id: "implement", role: "engineer", next: "checks" },
      { id: "checks", command: "make test", onFailure: { goto: "repair", maxTimes: 2 }, next: "ship" },
      { id: "repair", kind: "implement", role: "engineer", next: "stop" },
      { id: "ship", approval: "merge" },
    ]);
    expect(validateFactoryGraph(explicitStop)).toEqual([]);
  });

  it("reserves the stage id stop", () => {
    const result = FactoryDefinitionSchema.safeParse({ ...specFactory(), stages: [
      { id: "implement", role: "engineer", next: "stop" },
      { id: "stop", kind: "implement", role: "engineer", next: "ship" },
      { id: "ship", approval: "merge" },
    ] });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((issue) => issue.path.join("."))).toContain("stages.1.id");
  });

  it("checks roles and their workflow and output when roles are given", () => {
    const def = parseFactory(specFactory());
    const roles = new Map([["engineer", { workflow: "repo_pr" as const, output: "commits" as const }]]);
    expect(validateFactoryGraph(def, roles)).toEqual([expect.objectContaining({ code: "unknown_role", path: ["stages", 1, "role"] })]);
    roles.set("reviewer", { workflow: "repo_pr", output: "commits" });
    expect(validateFactoryGraph(def, roles)).toEqual([expect.objectContaining({ code: "role_output_mismatch", path: ["stages", 1, "role"] })]);
  });

  it("requires a pr.title template and refuses unknown placeholders and multi-line titles", () => {
    const { pr, ...rest } = specFactory();
    expect(FactoryDefinitionSchema.safeParse(rest).success).toBe(false);
    expect(FactoryDefinitionSchema.safeParse({ ...rest, pr: { title: "{type}: {secret}" } }).success).toBe(false);
    expect(FactoryDefinitionSchema.safeParse({ ...rest, pr: { title: "a\nb" } }).success).toBe(false);
    expect(pr).toBeDefined();
  });

  it("renders PR templates once and validates Conventional Commit titles", () => {
    const title = renderFactoryPrTemplate("{type}({scope}): {summary}", { type: "feat", scope: "chat", summary: "add {run_url} toggle" });
    expect(title).toBe("feat(chat): add {run_url} toggle");
    expect(isConventionalCommitTitle(title)).toBe(true);
    expect(isConventionalCommitTitle("Add toggle")).toBe(false);
    expect(isConventionalCommitTitle("wip(chat): x")).toBe(false);
  });

  it("bounds maxActiveRuns and reconcileSeconds", () => {
    expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), concurrency: { maxActiveRuns: 11 } }).success).toBe(false);
    expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), listen: { reconcileSeconds: 5 } }).success).toBe(false);
  });

  it("rejects repos and refs with traversal", () => {
    expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), repo: "HamedMP/../x" }).success).toBe(false);
    expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), baseRef: "main/../../etc" }).success).toBe(false);
  });

  it("rejects refs that git refuses", () => {
    for (const baseRef of ["feature/.hidden", "release.lock/fix", "feature.", "main.lock"]) {
      expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), baseRef }).success, baseRef).toBe(false);
    }
    for (const baseRef of ["main", "release/1.2", "feat/a.b"]) {
      expect(FactoryDefinitionSchema.safeParse({ ...specFactory(), baseRef }).success, baseRef).toBe(true);
    }
  });
});

describe("restore requests", () => {
  it("accepts the version the owner saw and rejects an invalid one", () => {
    expect(RestoreFactoryFileBodySchema.parse({ version: 2, baseVersion: 5 })).toEqual({ version: 2, baseVersion: 5 });
    expect(RestoreFactoryFileBodySchema.safeParse({ version: 2 }).success).toBe(true);
    expect(RestoreFactoryFileBodySchema.safeParse({ version: 2, baseVersion: 0 }).success).toBe(false);
  });
});

describe("role templates", () => {
  it("parses the spec engineer role", () => {
    const role = RoleTemplateSchema.parse({ ...SPEC_ENGINEER_FRONT_MATTER, instructions: "Build it." });
    expect(role).toMatchObject({ id: "engineer", harness: "claude", output: "commits", maxTurns: 3 });
  });

  it("rejects unknown keys, unknown harnesses, too many skills and oversize instructions", () => {
    const base = { ...SPEC_ENGINEER_FRONT_MATTER, instructions: "x" };
    expect(RoleTemplateSchema.safeParse({ ...base, fullAuto: true }).success).toBe(false);
    expect(RoleTemplateSchema.safeParse({ ...base, harness: "bash" }).success).toBe(false);
    expect(RoleTemplateSchema.safeParse({ ...base, skills: Array.from({ length: 33 }, (_, i) => `s${i}`) }).success).toBe(false);
    expect(RoleTemplateSchema.safeParse({ ...base, instructions: "é".repeat(17 * 1024) }).success).toBe(false);
  });
});
