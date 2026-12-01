/**
 * Stage launch commands (spec 2730 "Role templates", "Employee computer
 * isolation"). The runner derives a terminal template
 * (`~/agents/templates/factory-<role>-<stage hash>.md`) whose `command` starts the role's
 * harness and model. Full-auto flags are used only on computers of
 * provisioning class `factory`; local test mode runs the normal interactive
 * mode; any other computer is refused.
 *
 * Every word of the command comes from validated values (harness enum, model
 * pattern, stage run id, a path built from ids) and is single-quoted. Card,
 * ticket and comment text never reach the command.
 */
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { FactoryError, RoleIdSchema, StageRunIdSchema, type FactoryHarness } from "@matrix-os/contracts/factory";

export type FactoryCommandMode = "full_auto" | "interactive";

/** Whether this computer may run stages, and in which mode. */
export function resolveFactoryCommandMode(input: { provisioningClass: string | undefined; localMode: boolean }): FactoryCommandMode {
  if (input.provisioningClass === "factory") return "full_auto";
  if (input.localMode) return "interactive";
  throw new FactoryError("full_auto_refused", 403);
}

const MODEL = /^[A-Za-z0-9@][A-Za-z0-9_.:@/\[\]-]*$/;

/** argv for a harness; `model: "default"` leaves the harness's own default. */
export function buildHarnessArgv(harness: FactoryHarness, model: string | null, mode: FactoryCommandMode): string[] {
  const chosen = model && model !== "default" ? model : null;
  if (chosen !== null && (chosen.length > 160 || !MODEL.test(chosen))) throw new FactoryError("invalid_request", 400);
  switch (harness) {
    case "claude":
      return ["claude", ...(mode === "full_auto" ? ["--dangerously-skip-permissions"] : []), ...(chosen ? ["--model", chosen] : [])];
    case "codex":
      return ["codex", ...(mode === "full_auto" ? ["--dangerously-bypass-approvals-and-sandbox"] : []), ...(chosen ? ["--model", chosen] : [])];
    case "opencode":
      return ["opencode", ...(chosen ? ["--model", chosen] : [])];
    case "pi":
      return ["pi", ...(chosen ? ["--model", chosen] : [])];
    default: {
      const unknown: never = harness;
      void unknown;
      throw new FactoryError("harness_unsupported", 400);
    }
  }
}

/** POSIX single-quote one word. */
export function shellQuote(word: string): string {
  if (word.includes("\0")) throw new FactoryError("invalid_request", 400);
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

export interface StageCommandInput {
  harness: FactoryHarness;
  model: string | null;
  mode: FactoryCommandMode;
  stageRunId: string;
  /** Absolute stage folder, built from validated ids. */
  stageDir: string;
  /** Credential variables to unset in the tab (`env -u`); see `stageEnvUnsets`. */
  unset?: readonly string[];
}

/** The template `command`: stage identity in the environment, then the harness. */
export function buildStageCommand(input: StageCommandInput): string {
  const stageRunId = StageRunIdSchema.parse(input.stageRunId);
  if (!input.stageDir.startsWith("/") || /[\0\r\n]/.test(input.stageDir)) throw new FactoryError("invalid_request", 400);
  const env = [
    `MATRIX_FACTORY_STAGE_RUN=${shellQuote(stageRunId)}`,
    `MATRIX_FACTORY_STAGE_DIR=${shellQuote(input.stageDir)}`,
  ];
  const unset = (input.unset ?? []).filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)).flatMap((name) => ["-u", name]);
  return ["exec", "env", ...unset, ...env, ...buildHarnessArgv(input.harness, input.model, input.mode).map(shellQuote)].join(" ");
}

/** One template per stage run: local employees share a home, and two stages of one role must never read each other's. */
export function factoryTemplateName(roleId: string, stageRunId: string): string {
  return `factory-${RoleIdSchema.parse(roleId)}-${createHash("sha256").update(StageRunIdSchema.parse(stageRunId)).digest("hex").slice(0, 12)}`;
}

/** The derived template file: front matter only. The first message is the runner's short pointer. */
export function renderFactoryTemplate(input: { roleId: string; stageRunId: string; roleName: string; command: string }): string {
  const frontMatter = stringifyYaml({
    name: factoryTemplateName(input.roleId, input.stageRunId),
    description: `Factory role ${input.roleName.slice(0, 80)}`,
    command: input.command,
  }, { lineWidth: 0 });
  return `---\n${frontMatter}---\n`;
}

/** Write the stage's template atomically, owner-only; the stage removes it once its tab has started. */
export async function writeFactoryTemplate(homePath: string, roleId: string, stageRunId: string, content: string): Promise<string> {
  const dir = join(homePath, "agents", "templates");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new FactoryError("internal_error", 500);
  const file = join(dir, `${factoryTemplateName(roleId, stageRunId)}.md`);
  const temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  let renamed = false;
  try {
    await handle.writeFile(content); await handle.close();
    await rename(temporary, file); renamed = true;
  } finally {
    if (!renamed) {
      await handle.close().catch((error: unknown) => { console.warn("[factory-runner] template close failed", error instanceof Error ? error.name : "unknown"); });
      await unlink(temporary).catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== "ENOENT") console.warn("[factory-runner] template cleanup failed");
      });
    }
  }
  return file;
}
