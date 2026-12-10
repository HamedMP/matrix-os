import { basename } from "node:path";
import { defineCommand } from "citty";
import { shouldShowHerdrSessions } from "@matrix-os/contracts/herdr-terminals";
import { resolveCliProfile } from "../profiles.js";
import { formatCliError, formatCliErrorMessage, formatCliSuccess } from "../output.js";
import { createShellClient, type ShellClient, type TerminalRef } from "../shell-client.js";
import { requireCliAuth, requireCliAuthToken } from "../auth-state.js";
import { readShellComputer } from "../computer-names.js";

const TERMINAL_WORKSPACE_ID = /^tws_[0-9a-f]{32}$/;
const TERMINAL_TAB_ID = /^tt_[0-9a-f]{32}$/;
const PROJECT_ID = /^proj_[0-9a-f]{16,64}$/;
const SHELL_USAGE = "Usage: matrix shell list|new|connect|rm|run|get|read|send|keys|interrupt|wait|wait-children|label|report|templates [--project <project>] [--tab <tab>]";

export const commonArgs = {
  profile: { type: "string", required: false },
  dev: { type: "boolean", required: false, default: false },
  gateway: { type: "string", required: false },
  token: { type: "string", required: false },
  json: { type: "boolean", required: false, default: false },
} as const;

type ProjectRecord = { id: string; label: string };
export type TabRecord = { id: string; name: string; cwd?: string; status?: string };
export type WorkspaceRecord = {
  id: string;
  scope: "main" | "project";
  projectId?: string;
  tabs: TabRecord[];
};

export async function clientFromArgs(args: Record<string, unknown>): Promise<ShellClient> {
  const profile = await resolveCliProfile(args);
  const token = await requireCliAuthToken(profile);
  return createShellClient({ gatewayUrl: profile.gatewayUrl, token });
}

export function codedError(message: string, code = "invalid_request"): Error {
  return Object.assign(new Error(message), { code });
}

export function writeError(err: unknown, json: boolean): void {
  const code = err instanceof Error && "code" in err && typeof (err as { code?: unknown }).code === "string"
    ? (err as { code: string }).code
    : "request_failed";
  const safeMessage = code === "invalid_request" || code === "not_authenticated" ? (err instanceof Error ? err.message : undefined) : undefined;
  console.error(json ? formatCliError(code, safeMessage) : safeMessage ?? formatCliErrorMessage(code));
}

function parseProjects(value: unknown[]): ProjectRecord[] {
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    return typeof record.id === "string" && typeof record.label === "string" ? [{ id: record.id, label: record.label }] : [];
  });
}

function parseWorkspaces(value: unknown[]): WorkspaceRecord[] {
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    if (!TERMINAL_WORKSPACE_ID.test(String(record.id)) || (record.scope !== "main" && record.scope !== "project") || !Array.isArray(record.tabs)) return [];
    const tabs = record.tabs.flatMap((tab) => {
      if (!tab || typeof tab !== "object") return [];
      const candidate = tab as Record<string, unknown>;
      if (!TERMINAL_TAB_ID.test(String(candidate.id)) || typeof candidate.name !== "string") return [];
      return [{
        id: String(candidate.id),
        name: candidate.name,
        ...(typeof candidate.cwd === "string" ? { cwd: candidate.cwd } : {}),
        ...(typeof candidate.status === "string" ? { status: candidate.status } : {}),
      }];
    });
    return [{
      id: String(record.id),
      scope: record.scope,
      ...(typeof record.projectId === "string" ? { projectId: record.projectId } : {}),
      tabs,
    }];
  });
}

function projectForInput(projects: ProjectRecord[], requested: unknown): ProjectRecord | null | undefined {
  if (requested === "main") return null;
  if (typeof requested === "string") {
    return projects.find((project) => project.id === requested || project.label === requested);
  }
  const localProject = basename(process.cwd());
  return projects.find((project) => project.label === localProject);
}

export async function resolveWorkspace(client: ShellClient, requestedProject: unknown): Promise<{ workspace: WorkspaceRecord; project: ProjectRecord | null }> {
  const [rawProjects, rawWorkspaces] = await Promise.all([client.listProjects(), client.listWorkspaces()]);
  const projects = parseProjects(rawProjects);
  const workspaces = parseWorkspaces(rawWorkspaces);
  const project = projectForInput(projects, requestedProject);
  if (typeof requestedProject === "string" && requestedProject !== "main" && !project) {
    throw codedError("Project not found");
  }
  const existing = project
    ? workspaces.find((workspace) => workspace.scope === "project" && workspace.projectId === project.id)
    : workspaces.find((workspace) => workspace.scope === "main");
  if (existing) return { workspace: existing, project: project ?? null };
  const ensured = await client.ensureWorkspace(project ? { projectId: project.id } : {});
  const parsed = parseWorkspaces([ensured.workspace ?? ensured])[0];
  if (!parsed) throw codedError("Terminal workspace unavailable", "request_failed");
  return { workspace: parsed, project: project ?? null };
}

export function resolveTab(workspace: WorkspaceRecord, value: unknown): TabRecord {
  if (typeof value !== "string" || !value) throw codedError("--tab is required");
  const byId = workspace.tabs.find((tab) => tab.id === value);
  if (byId) return byId;
  const named = workspace.tabs.filter((tab) => tab.name === value);
  // A finished tab keeps its name; a live tab of the same name is the one meant.
  const live = named.filter((tab) => tab.status !== "exited" && tab.status !== "failed");
  const matches = live.length > 0 ? live : named;
  if (matches.length !== 1) throw codedError(matches.length > 1 ? "Tab name is ambiguous; use its tab id" : "Tab not found");
  return matches[0]!;
}

export function refFor(workspace: WorkspaceRecord, tab: TabRecord): TerminalRef {
  return { workspaceId: workspace.id, tabId: tab.id };
}

const SAFE_ERROR_KIND = /^[a-z][a-z0-9_]{0,63}$/;

function herdrErrorKind(error: unknown): string {
  const code = error instanceof Error && "code" in error ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && SAFE_ERROR_KIND.test(code) ? code : "request_failed";
}

const listCommand = defineCommand({
  meta: { name: "list", description: "List terminal tabs grouped by project" },
  args: commonArgs,
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const profile = await resolveCliProfile(args);
      const session = await requireCliAuth(profile);
      const client = createShellClient({ gatewayUrl: profile.gatewayUrl, token: session.token });
      const [projects, workspaces, herdrList, computer] = await Promise.all([
        client.listProjects(),
        client.listWorkspaces(),
        // Herdr is optional: an older gateway or an unreachable core only hides the section.
        // The failure is reported on stderr as a coded kind only, never its raw message.
        client.listHerdrSessions().catch((error: unknown) => {
          console.warn(`Herdr sessions unavailable (${herdrErrorKind(error)})`);
          return null;
        }),
        readShellComputer(profile, session.auth),
      ]);
      const projectLabels = new Map(parseProjects(projects).map((project) => [project.id, project.label]));
      const parsed = parseWorkspaces(workspaces);
      const herdr = shouldShowHerdrSessions(herdrList) ? herdrList!.sessions : [];
      if (json) {
        console.log(formatCliSuccess({
          ...(computer ? { computer } : {}),
          workspaces: parsed,
          ...(herdr.length > 0 ? { herdr } : {}),
        }));
        return;
      }
      if (computer) console.log(`Computer: ${computer.name}`);
      if (parsed.every((workspace) => workspace.tabs.length === 0) && herdr.length === 0) {
        console.log("No terminal tabs.");
        return;
      }
      for (const workspace of parsed) {
        console.log(`${workspace.scope === "main" ? "main" : projectLabels.get(workspace.projectId ?? "") ?? workspace.projectId}:`);
        for (const tab of workspace.tabs) console.log(`  ${tab.id}  ${tab.name}  ${tab.status ?? "unknown"}  ${tab.cwd ?? ""}`.trimEnd());
      }
      if (herdr.length > 0) console.log("herdr:");
      for (const session of herdr) console.log(`  ${session.id}  ${session.title}  ${session.status ?? ""}  ${session.statusMessage ?? ""}`.trimEnd());
    } catch (err) {
      writeError(err, json);
      process.exitCode = 1;
    }
  },
});

const connectCommand = defineCommand({
  meta: { name: "connect", description: "Connect to one terminal tab" },
  args: {
    project: { type: "string", required: false },
    tab: { type: "string", required: true },
    fromSeq: { type: "string", required: false },
    noMouse: { type: "boolean", required: false, default: false },
    noRichPaste: { type: "boolean", required: false, default: false },
    ...commonArgs,
  },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const client = await clientFromArgs(args);
      const { workspace } = await resolveWorkspace(client, args.project);
      const tab = resolveTab(workspace, args.tab);
      const result = await client.attachTab(refFor(workspace, tab), {
        ...(json ? { output: process.stderr, errorOutput: process.stderr } : {}),
        ...(args.noMouse === true ? { mouse: false } : {}),
        ...(args.noRichPaste === true ? { noRichPaste: true } : {}),
        ...(typeof args.fromSeq === "string" && /^\d+$/.test(args.fromSeq) ? { fromSeq: Number(args.fromSeq) } : {}),
        cwd: tab.cwd,
      });
      console.log(json ? formatCliSuccess({ detached: result.detached, terminalRef: refFor(workspace, tab) }) : "Detached.");
    } catch (err) {
      writeError(err, json);
      process.exitCode = 1;
    }
  },
});

const newCommand = defineCommand({
  meta: { name: "new", description: "Create a terminal tab" },
  args: {
    project: { type: "string", required: false },
    name: { type: "string", required: false },
    cwd: { type: "string", required: false },
    attach: { type: "boolean", required: false, default: false },
    ...commonArgs,
  },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const client = await clientFromArgs(args);
      const { workspace, project } = await resolveWorkspace(client, args.project);
      const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "Shell";
      const response = await client.createTab(workspace.id, {
        name,
        cwd: typeof args.cwd === "string" ? args.cwd : project ? `projects/${project.label}` : "",
      });
      const tab = response.tab as TabRecord | undefined;
      if (!tab || !TERMINAL_TAB_ID.test(tab.id)) throw codedError("Invalid terminal tab response", "request_failed");
      const ref = refFor(workspace, tab);
      if (args.attach === true) await client.attachTab(ref, { cwd: tab.cwd });
      console.log(json ? formatCliSuccess({ terminalRef: ref, tab }) : `Created terminal tab ${tab.name} (${tab.id})`);
    } catch (err) {
      writeError(err, json);
      process.exitCode = 1;
    }
  },
});

const removeCommand = defineCommand({
  meta: { name: "rm", description: "Terminate one terminal tab" },
  args: { project: { type: "string", required: false }, tab: { type: "string", required: true }, ...commonArgs },
  run: async ({ args }) => {
    const json = args.json === true;
    try {
      const client = await clientFromArgs(args);
      const { workspace } = await resolveWorkspace(client, args.project);
      const tab = resolveTab(workspace, args.tab);
      await client.terminateTab(refFor(workspace, tab));
      console.log(json ? formatCliSuccess({ terminated: true, terminalRef: refFor(workspace, tab) }) : `Terminated ${tab.name}.`);
    } catch (err) {
      writeError(err, json);
      process.exitCode = 1;
    }
  },
});

export const shellCommand = defineCommand({
  meta: { name: "shell", description: "Manage project-scoped terminal tabs" },
  args: commonArgs,
  // Loaded lazily: shell-agent imports this module's helpers.
  subCommands: {
    ls: listCommand, list: listCommand, new: newCommand, connect: connectCommand, rm: removeCommand,
    get: () => import("./shell-agent.js").then((module) => module.shellGetCommand),
    read: () => import("./shell-agent.js").then((module) => module.shellReadCommand),
    send: () => import("./shell-agent.js").then((module) => module.shellSendCommand),
    keys: () => import("./shell-agent.js").then((module) => module.shellKeysCommand),
    interrupt: () => import("./shell-agent.js").then((module) => module.shellInterruptCommand),
    wait: () => import("./shell-agent.js").then((module) => module.shellWaitCommand),
    run: () => import("./shell-orchestration.js").then((module) => module.shellRunCommand),
    templates: () => import("./shell-orchestration.js").then((module) => module.shellTemplatesCommand),
    label: () => import("./shell-orchestration.js").then((module) => module.shellLabelCommand),
    report: () => import("./shell-orchestration.js").then((module) => module.shellReportCommand),
    "wait-children": () => import("./shell-orchestration.js").then((module) => module.shellWaitChildrenCommand),
  },
  run: ({ rawArgs }) => {
    if (!rawArgs?.length) console.log(SHELL_USAGE);
  },
});
