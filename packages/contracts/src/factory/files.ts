/**
 * Factory and role file formats (spec 2730 "Factory file" and "Role templates").
 * Files are parsed by the gateway (`yaml` / front matter) and validated here;
 * unknown keys are rejected. `validateFactoryGraph` checks the rules a schema
 * cannot express and returns issues with paths, the same shape as Zod issues.
 */
import { z } from "zod/v4";
import { FactorySlugSchema, GitRefSchema, GithubRepoSchema, RoleIdSchema, SlackChannelIdSchema } from "./ids.js";

export const FACTORY_FILE_LIMITS = {
  factoryBytes: 64 * 1024,
  roleBytes: 40 * 1024,
  roleInstructionsBytes: 32 * 1024,
  versionMessage: 500,
  stages: 32,
  skills: 32,
  prTitle: 200,
  prBody: 4000,
  command: 1000,
} as const;

export const FACTORY_SCHEMA_ID = "matrix.factory/v1";
export const ROLE_SCHEMA_ID = "matrix.role/v1";

export const FACTORY_WORKFLOWS = ["repo_pr"] as const;
export const FactoryWorkflowSchema = z.enum(FACTORY_WORKFLOWS);
export type FactoryWorkflow = z.infer<typeof FactoryWorkflowSchema>;

/** Every stage kind the format knows. Phase 1 runs the first four. */
export const STAGE_KINDS = ["implement", "review", "checks", "ship", "triage", "spec", "verify"] as const;
export const PHASE1_STAGE_KINDS = ["implement", "review", "checks", "ship"] as const;
export const StageKind = z.enum(STAGE_KINDS);
export type StageKind = z.infer<typeof StageKind>;
export type Phase1StageKind = (typeof PHASE1_STAGE_KINDS)[number];
export function isPhase1StageKind(kind: StageKind): kind is Phase1StageKind {
  return (PHASE1_STAGE_KINDS as readonly string[]).includes(kind);
}

export const FACTORY_HARNESSES = ["claude", "codex", "opencode", "pi"] as const;
export const FactoryHarnessSchema = z.enum(FACTORY_HARNESSES);
export type FactoryHarness = z.infer<typeof FactoryHarnessSchema>;

/** Placeholders `pr.title` and `pr.body` may use; the runner fills them, anything else is a file error. */
export const FACTORY_PR_PLACEHOLDERS = ["type", "scope", "summary", "card_key", "card_title", "linear_id", "linear_url", "run_url", "run_id"] as const;
export type FactoryPrPlaceholder = (typeof FACTORY_PR_PLACEHOLDERS)[number];

function placeholdersIn(template: string): string[] {
  return [...template.matchAll(/\{([a-z_]+)\}/g)].map((match) => match[1]!);
}
const knownPlaceholders = (template: string) =>
  placeholdersIn(template).every((name) => (FACTORY_PR_PLACEHOLDERS as readonly string[]).includes(name));

/** Fill `{placeholder}` values; missing values become empty strings. Text is substituted once, never re-expanded. */
export function renderFactoryPrTemplate(template: string, values: Partial<Record<FactoryPrPlaceholder, string>>): string {
  return template.replace(/\{([a-z_]+)\}/g, (whole, name: string) =>
    (FACTORY_PR_PLACEHOLDERS as readonly string[]).includes(name) ? (values[name as FactoryPrPlaceholder] ?? "") : whole);
}

const CONVENTIONAL_TYPES = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"];
/** `type(scope)!: summary` with a known type, a lowercase scope and a non-empty summary, ≤ 200 characters. */
export function isConventionalCommitTitle(title: string): boolean {
  if (title.length > FACTORY_FILE_LIMITS.prTitle || /[\r\n]/.test(title)) return false;
  const match = /^([a-z]+)(\([a-z0-9][a-z0-9._/-]{0,40}\))?(!)?: (\S.*)$/.exec(title);
  return Boolean(match && CONVENTIONAL_TYPES.includes(match[1]!));
}

/** `stop` is reserved: as a `next` or `onFailure` target it ends the run. */
const StageIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
  .refine((value) => value !== "stop", "The stage id stop is reserved");
/** A stage id, or `stop` to end the run. */
const StageTargetSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

const RawStageSchema = z.strictObject({
  id: StageIdSchema,
  /** Defaults to the id when the id is a stage kind (`implement`, `review`, …). */
  kind: StageKind.optional(),
  role: RoleIdSchema.optional(),
  fixRole: RoleIdSchema.optional(),
  gate: z.enum(["findings_only", "findings_and_verify"]).optional(),
  maxRounds: z.number().int().min(1).max(10).optional(),
  command: z.string().trim().min(1).max(FACTORY_FILE_LIMITS.command).optional(),
  requireCi: z.boolean().optional(),
  onFailure: z.strictObject({ goto: StageTargetSchema, maxTimes: z.number().int().min(1).max(5) }).optional(),
  approval: z.enum(["merge"]).optional(),
  next: StageTargetSchema.optional(),
});

const STAGE_FIELDS: Record<StageKind, { required: string[]; allowed: string[] }> = {
  implement: { required: ["role"], allowed: ["role", "next"] },
  review: { required: ["role", "fixRole"], allowed: ["role", "fixRole", "gate", "maxRounds", "next"] },
  checks: { required: ["command"], allowed: ["command", "requireCi", "onFailure", "next"] },
  ship: { required: ["approval"], allowed: ["approval"] },
  triage: { required: [], allowed: ["role", "next"] },
  spec: { required: [], allowed: ["role", "next"] },
  verify: { required: [], allowed: ["role", "next", "onFailure"] },
};

export const FactoryStageSchema = RawStageSchema.superRefine((stage, ctx) => {
  const kind = stage.kind ?? (StageKind.safeParse(stage.id).success ? (stage.id as StageKind) : undefined);
  if (!kind) {
    ctx.addIssue({ code: "custom", path: ["kind"], message: "Set kind; the id is not a stage kind" });
    return;
  }
  const fields = STAGE_FIELDS[kind];
  for (const key of fields.required) {
    if ((stage as Record<string, unknown>)[key] === undefined) ctx.addIssue({ code: "custom", path: [key], message: `${kind} stages need ${key}` });
  }
  for (const key of Object.keys(stage)) {
    if (key === "id" || key === "kind") continue;
    if (!fields.allowed.includes(key)) ctx.addIssue({ code: "custom", path: [key], message: `${key} is not used by ${kind} stages` });
  }
}).transform((stage) => {
  const kind = (stage.kind ?? stage.id) as StageKind;
  return {
    ...stage,
    kind,
    ...(kind === "review" ? { gate: stage.gate ?? "findings_only" as const, maxRounds: stage.maxRounds ?? 3 } : {}),
    ...(kind === "checks" ? { requireCi: stage.requireCi ?? false } : {}),
  };
});
export type FactoryStage = z.output<typeof FactoryStageSchema>;

export const FactoryTriggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("board") }),
  z.strictObject({ kind: z.literal("linear") }),
  z.strictObject({ kind: z.literal("slack"), channel: SlackChannelIdSchema }),
  /** Reserved for production monitoring; parses, refused at save. */
  z.strictObject({ kind: z.literal("monitor") }),
]);
export type FactoryTrigger = z.infer<typeof FactoryTriggerSchema>;

const PrTemplateSchema = (max: number) => z.string().min(1).max(max)
  .refine(knownPlaceholders, { message: `Use only these placeholders: ${FACTORY_PR_PLACEHOLDERS.join(", ")}` });

export const FactoryPrConventionsSchema = z.strictObject({
  /** Filled by the runner, then validated as a Conventional Commit title. */
  title: PrTemplateSchema(FACTORY_FILE_LIMITS.prTitle).refine((value) => !/[\r\n]/.test(value), "One line only"),
  body: PrTemplateSchema(FACTORY_FILE_LIMITS.prBody).optional(),
  limits: z.strictObject({
    maxFiles: z.number().int().min(1).max(1000).optional(),
    maxAdditions: z.number().int().min(1).max(100_000).optional(),
  }).optional(),
});

/** `matrix.factory/v1`: one loop over one repo and one project board. */
export const FactoryDefinitionSchema = z.strictObject({
  schema: z.literal(FACTORY_SCHEMA_ID),
  id: FactorySlugSchema,
  name: z.string().trim().min(1).max(80),
  workflow: FactoryWorkflowSchema,
  repo: GithubRepoSchema,
  baseRef: GitRefSchema.default("main"),
  /** The Matrix project slug whose board feeds this factory. */
  project: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/),
  triggers: z.array(FactoryTriggerSchema).min(1).max(8),
  listen: z.strictObject({ reconcileSeconds: z.number().int().min(10).max(300).default(30) }).default({ reconcileSeconds: 30 }),
  thread: z.strictObject({ slackChannel: SlackChannelIdSchema.optional() }).optional(),
  pr: FactoryPrConventionsSchema,
  stages: z.array(FactoryStageSchema).min(1).max(FACTORY_FILE_LIMITS.stages),
  budgets: z.strictObject({
    maxRunMinutes: z.number().int().min(1).max(7 * 24 * 60).default(360),
    maxCostUsd: z.number().min(0).max(10_000).default(60),
  }).default({ maxRunMinutes: 360, maxCostUsd: 60 }),
  concurrency: z.strictObject({ maxActiveRuns: z.number().int().min(1).max(10).default(3) }).default({ maxActiveRuns: 3 }),
});
export type FactoryDefinition = z.output<typeof FactoryDefinitionSchema>;

/** Role front matter (`matrix.role/v1`); `instructions` is the Markdown body. */
export const RoleTemplateSchema = z.strictObject({
  schema: z.literal(ROLE_SCHEMA_ID),
  id: RoleIdSchema,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(""),
  workflow: FactoryWorkflowSchema,
  harness: FactoryHarnessSchema,
  model: z.string().min(1).max(160).regex(/^[A-Za-z0-9@][A-Za-z0-9_.:@/\[\]-]*$/).default("default"),
  skills: z.array(z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)).max(FACTORY_FILE_LIMITS.skills).default([]),
  budgets: z.strictObject({
    maxStageMinutes: z.number().int().min(1).max(720).default(120),
    maxCostUsd: z.number().min(0).max(1000).default(25),
  }).default({ maxStageMinutes: 120, maxCostUsd: 25 }),
  maxTurns: z.number().int().min(0).max(10).default(3),
  stallMinutes: z.number().int().min(1).max(120).default(15),
  output: z.enum(["commits", "findings"]),
  instructions: z.string().max(FACTORY_FILE_LIMITS.roleInstructionsBytes)
    .refine((value) => new TextEncoder().encode(value).byteLength <= FACTORY_FILE_LIMITS.roleInstructionsBytes, "Instructions are over 32 KiB"),
});
export type RoleTemplate = z.output<typeof RoleTemplateSchema>;

// ---------------------------------------------------------------------------
// Graph rules.

export const FACTORY_ISSUE_CODES = [
  "invalid_schema", "duplicate_stage", "unknown_target", "ship_unreachable", "unbounded_cycle",
  "stage_not_available", "trigger_not_available", "unknown_role", "role_workflow_mismatch", "role_output_mismatch",
] as const;
export type FactoryIssueCode = (typeof FACTORY_ISSUE_CODES)[number];

/** One problem in a factory or role file; `path` points into the parsed document like a Zod issue path. */
export interface FactoryIssue {
  code: FactoryIssueCode;
  path: Array<string | number>;
  message: string;
}

/** Zod issues as factory issues, for "invalid file" reports. */
export function factoryIssuesFromZod(error: z.ZodError): FactoryIssue[] {
  return error.issues.slice(0, 50).map((issue) => ({
    code: "invalid_schema" as const,
    path: issue.path.map((part) => (typeof part === "symbol" ? String(part) : part)),
    message: issue.message.slice(0, 300),
  }));
}

export interface FactoryGraphRoles {
  /** Known valid roles by id; when given, every stage role must resolve with a matching workflow and output. */
  get(roleId: string): Pick<RoleTemplate, "workflow" | "output"> | undefined;
}

/**
 * Rules beyond the schema: unique stage ids, targets that exist, a `next` walk
 * from the first stage that reaches `ship` or `stop`, an explicit `next` on every
 * non-ship stage, no `next` cycle from any
 * stage (loops only through bounded `onFailure`, review rounds and ship rework), Phase 1
 * stage kinds only, and (with `roles`) roles that resolve with the right workflow.
 */
export function validateFactoryGraph(def: FactoryDefinition, roles?: FactoryGraphRoles): FactoryIssue[] {
  const issues: FactoryIssue[] = [];
  const index = new Map<string, number>();
  def.stages.forEach((stage, i) => {
    if (index.has(stage.id)) issues.push({ code: "duplicate_stage", path: ["stages", i, "id"], message: `Stage id ${stage.id} is used twice` });
    else index.set(stage.id, i);
    if (!isPhase1StageKind(stage.kind)) {
      issues.push({ code: "stage_not_available", path: ["stages", i, "kind"], message: `${stage.kind} stages are available in a later phase` });
    }
    if (stage.kind === "review" && stage.gate === "findings_and_verify") {
      issues.push({ code: "stage_not_available", path: ["stages", i, "gate"], message: "Verification is available in a later phase" });
    }
    const targets: Array<[string, Array<string | number>]> = [];
    if (stage.next) targets.push([stage.next, ["stages", i, "next"]]);
    if (stage.onFailure) targets.push([stage.onFailure.goto, ["stages", i, "onFailure", "goto"]]);
    for (const [target, path] of targets) {
      if (target !== "stop" && !def.stages.some((candidate) => candidate.id === target)) {
        issues.push({ code: "unknown_target", path, message: `No stage named ${target}` });
      }
    }
    for (const field of ["role", "fixRole"] as const) {
      const roleId = stage[field];
      if (!roleId || !roles) continue;
      const role = roles.get(roleId);
      const path = ["stages", i, field];
      if (!role) issues.push({ code: "unknown_role", path, message: `No valid role named ${roleId}` });
      else if (role.workflow !== def.workflow) issues.push({ code: "role_workflow_mismatch", path, message: `Role ${roleId} is for ${role.workflow}` });
      else {
        const expected = stage.kind === "review" && field === "role" ? "findings" : stage.kind === "implement" || field === "fixRole" ? "commits" : null;
        if (expected && role.output !== expected) issues.push({ code: "role_output_mismatch", path, message: `Role ${roleId} must output ${expected}` });
      }
    }
  });
  def.triggers.forEach((trigger, i) => {
    if (trigger.kind === "monitor") issues.push({ code: "trigger_not_available", path: ["triggers", i, "kind"], message: "Monitor triggers are available in a later phase" });
  });
  if (issues.some((issue) => issue.code === "duplicate_stage" || issue.code === "unknown_target")) return issues;

  // Walk `next` from the first stage: it must end at ship or stop and never revisit a stage.
  const seen = new Set<string>();
  let current: FactoryStage | undefined = def.stages[0];
  while (current) {
    const i = index.get(current.id)!;
    if (seen.has(current.id)) {
      issues.push({ code: "unbounded_cycle", path: ["stages", i, "id"], message: `Stage ${current.id} is reached again through next` });
      break;
    }
    seen.add(current.id);
    if (current.kind === "ship") break;
    if (!current.next) {
      issues.push({ code: "ship_unreachable", path: ["stages", i, "next"], message: `Stage ${current.id} needs next (a stage, or stop)` });
      break;
    }
    if (current.next === "stop") break;
    current = def.stages[index.get(current.next)!];
  }
  // Stages off that path (reached through onFailure) must not loop through next either,
  // and must name their next: a missing next would end the run as done after a repair
  // instead of rerunning checks or reaching ship, so ending early needs an explicit stop.
  const checked = new Set(seen);
  for (const start of def.stages) {
    const path = new Set<string>();
    let stage: FactoryStage | undefined = start;
    while (stage && !checked.has(stage.id)) {
      const i = index.get(stage.id)!;
      if (path.has(stage.id)) {
        issues.push({ code: "unbounded_cycle", path: ["stages", i, "id"], message: `Stage ${stage.id} is reached again through next` });
        break;
      }
      path.add(stage.id);
      if (stage.kind === "ship" || stage.next === "stop") break;
      if (!stage.next) {
        issues.push({ code: "ship_unreachable", path: ["stages", i, "next"], message: `Stage ${stage.id} needs next (a stage, or stop)` });
        break;
      }
      stage = def.stages[index.get(stage.next)!];
    }
    for (const id of path) checked.add(id);
  }
  def.stages.forEach((stage, i) => {
    if (stage.kind === "ship" && !seen.has(stage.id)) {
      issues.push({ code: "ship_unreachable", path: ["stages", i], message: `Stage ${stage.id} is never reached from ${def.stages[0]!.id}` });
    }
  });
  return issues;
}
