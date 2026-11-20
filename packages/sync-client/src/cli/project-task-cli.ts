import {
  createProjectTaskHttpClient, PROJECT_SLUG_PATTERN, ProjectTaskClientError, projectMatchesSession,
  resolveProjectSlug, resolveTaskId, type ProjectDirectory, type ProjectTaskClient,
} from "@matrix-os/contracts/project-task-client";
import { ProjectIdSchema, TaskIdSchema, type ProjectTask } from "@matrix-os/contracts/project-tasks";
import { resolveTerminalAgentCliConnection } from "./local-terminal-connection.js";
import { cliError, formatCliError, formatCliErrorMessage } from "./output.js";

export interface TaskCliContext {
  client: ProjectTaskClient & ProjectDirectory;
  projectSlug: string;
  /** The task session's own task, set only when the CLI runs inside that session. */
  sessionTaskId?: string;
}

const CLI_MESSAGES: Record<string, string> = {
  project_required: "Name the project with --project <slug>, or run inside a task session.",
  project_out_of_scope: "This task session belongs to another project. Run outside the session to use a different project.",
  task_ref_required: "Name the task: a task_… id or a key such as MOS-42.",
  invalid_session: "This session's MATRIX_PROJECT_ID is not valid.",
  invalid_input: "Invalid arguments. Run `matrix tasks --help`.",
  task_agent_working: "An agent of this task is still working. Pass --force to close it anyway.",
};

/**
 * Connection and project for `matrix tasks`. Inside a Matrix terminal it uses the
 * machine's local token; inside a task session the project comes from
 * MATRIX_PROJECT_ID and cannot be swapped for another one.
 */
export async function resolveTaskCliContext(
  flags: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<TaskCliContext> {
  const requested = typeof flags.project === "string" && flags.project !== "" ? flags.project : undefined;
  const sessionProjectId = env.MATRIX_PROJECT_ID || undefined;
  if (sessionProjectId !== undefined && !ProjectIdSchema.safeParse(sessionProjectId).success) throw cliError("invalid_session");
  if (sessionProjectId === undefined && requested === undefined) throw cliError("project_required");
  if (requested !== undefined && !PROJECT_SLUG_PATTERN.test(requested) && !ProjectIdSchema.safeParse(requested).success) {
    throw cliError("invalid_input");
  }

  const connection = await resolveTerminalAgentCliConnection(flags);
  const client = createProjectTaskHttpClient({
    baseUrl: connection.gatewayUrl,
    headers: () => ({ Authorization: `Bearer ${connection.token}` }),
  });

  if (sessionProjectId !== undefined) {
    const projectSlug = await resolveProjectSlug(client, sessionProjectId);
    if (requested !== undefined && !projectMatchesSession({ projectId: sessionProjectId, projectSlug }, requested)) {
      throw cliError("project_out_of_scope");
    }
    const taskId = env.MATRIX_TASK_ID && TaskIdSchema.safeParse(env.MATRIX_TASK_ID).success ? env.MATRIX_TASK_ID : undefined;
    return { client, projectSlug, ...(taskId ? { sessionTaskId: taskId } : {}) };
  }
  const projectSlug = PROJECT_SLUG_PATTERN.test(requested!) ? requested! : await resolveProjectSlug(client, requested!);
  return { client, projectSlug };
}

export async function resolveTaskArg(context: TaskCliContext, ref: string | undefined): Promise<string> {
  const value = ref ?? context.sessionTaskId;
  if (!value) throw cliError("task_ref_required");
  return resolveTaskId(context.client, context.projectSlug, value);
}

/** Text from the board is untrusted: drop terminal control sequences before printing it. */
export function clean(value: string, multiline = false): string {
  return value
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, "")
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(multiline ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g : /[\u0000-\u001f\u007f-\u009f]/g, "");
}

export function taskLine(task: ProjectTask): string {
  const assignee = task.assignee ? `  @${clean(task.assignee)}` : "";
  return `${clean(task.key)}  ${task.status}  ${task.priority}  ${clean(task.title)}${assignee}`;
}

export function taskDetail(task: ProjectTask): string[] {
  const lines = [`${clean(task.key)}  ${clean(task.title)}`, `status: ${task.status}  priority: ${task.priority}  revision: ${task.revision}`];
  if (task.assignee) lines.push(`assignee: ${clean(task.assignee)}`);
  if (task.labels.length) lines.push(`labels: ${task.labels.map((label) => clean(label)).join(", ")}`);
  if (task.branch) lines.push(`branch: ${clean(task.branch)}`);
  if (task.pullRequest) lines.push(`pull request: #${task.pullRequest.number} ${task.pullRequest.state} ${clean(task.pullRequest.url)}`);
  for (const session of task.sessions) lines.push(`${session.kind}: ${clean(session.title)} (${session.agentStatus})`);
  if (task.description) lines.push("", clean(task.description, true));
  return lines;
}

function errorCode(error: unknown): string {
  if (error instanceof ProjectTaskClientError) return error.code;
  const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string") return code;
  return "request_failed";
}

function errorMessage(error: unknown, code: string): string {
  if (error instanceof ProjectTaskClientError) {
    if (code === "task_revision_conflict") {
      const revision = error.task ? ` It is now at revision ${error.task.revision}.` : "";
      return `The task changed since it was read.${revision} Run \`matrix tasks get\` to see the change, then retry.`;
    }
    return CLI_MESSAGES[code] ?? error.message;
  }
  if (CLI_MESSAGES[code]) return CLI_MESSAGES[code];
  if (error instanceof Error && code !== "request_failed") return formatCliErrorMessage(code);
  console.warn("[matrix tasks] request failed", error instanceof Error ? error.name : "unknown_error");
  return "Request failed";
}

export function reportTaskCliError(error: unknown, json: boolean): void {
  const code = errorCode(error);
  const message = errorMessage(error, code);
  const details = error instanceof ProjectTaskClientError && error.task ? { currentRevision: error.task.revision } : undefined;
  if (json) console.log(formatCliError(code, message, details));
  else console.error(message);
  process.exitCode = 1;
}
