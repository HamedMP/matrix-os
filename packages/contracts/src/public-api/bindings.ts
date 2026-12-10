import { DOMAIN_BINDINGS } from "#public-api/domains/index";
import { APP_OS_OPERATIONS, isAppOsOperationName, type AppOsOperation, type AppOsOperationName } from "#app-os/operations";

/**
 * Transport bindings of the public operations (spec 2773 A1). The operation
 * itself lives once in `APP_OS_OPERATIONS`; a binding only says how it is
 * reached: REST `POST /api/v1/<name>`, a generated CLI command, an MCP tool.
 */
export type PublicApiGrantee = "app" | "view" | "token";
export type PublicMcpServer = "core" | "agents" | "browser" | "memory";

export interface PublicApiBinding {
  title: string;
  stability: "stable" | "beta";
  grantableTo: readonly PublicApiGrantee[];
  http: true;
  cli?: { group: string; verb: string; positional?: readonly string[]; aliases?: readonly string[] };
  /** Why a `stable` operation has no CLI command. */
  cliExempt?: string;
  mcp?: { server: PublicMcpServer; name?: string };
}

const coreBindings = {
  "system.describe": {
    title: "Describe this Matrix server", stability: "stable", grantableTo: ["app", "view", "token"], http: true,
    cli: { group: "api", verb: "describe" },
    mcp: { server: "core", name: "system_describe" },
  },
  "computers.list": {
    title: "List your computers", stability: "stable", grantableTo: ["app", "view", "token"], http: true,
    cli: { group: "computers", verb: "ls", aliases: ["list"] },
    mcp: { server: "core" },
  },
  "computers.get": {
    title: "Show one computer", stability: "stable", grantableTo: ["app", "view", "token"], http: true,
    cli: { group: "computers", verb: "show", positional: ["computer"] },
    mcp: { server: "core" },
  },
  "computers.update": { title: "Rename an owned computer", stability: "beta", grantableTo: [], http: true },
  "computers.health": { title: "Read a computer's heartbeat and release status", stability: "beta", grantableTo: ["token"], http: true },
  "computers.remove": { title: "Disconnect and remove an owned computer", stability: "beta", grantableTo: [], http: true },
  "views.list": {
    title: "List views", stability: "stable", grantableTo: ["app", "view", "token"], http: true,
    cli: { group: "views", verb: "ls", aliases: ["list"] }, mcp: { server: "core" },
  },
  "views.events": { title: "Follow view list changes", stability: "beta", grantableTo: [], http: true },
  "views.state.get": { title: "Read a view's state", stability: "beta", grantableTo: ["view", "token"], http: true },
  "views.state.patch": { title: "Save a view's state", stability: "beta", grantableTo: ["view", "token"], http: true },
  "views.enable": {
    title: "Enable a view", stability: "stable", grantableTo: [], http: true, cli: { group: "views", verb: "enable", positional: ["view"] },
  },
  "views.disable": {
    title: "Disable a view", stability: "stable", grantableTo: [], http: true, cli: { group: "views", verb: "disable", positional: ["view"] },
  },
  "views.uninstall": { title: "Uninstall a view", stability: "beta", grantableTo: ["token"], http: true },
  "views.restore": { title: "Restore a view you just uninstalled", stability: "beta", grantableTo: [], http: true },
  "views.crash.report": { title: "Report that a view crashed", stability: "beta", grantableTo: [], http: true },
  "views.install.preview": { title: "Preview a view from a Git URL", stability: "beta", grantableTo: ["token"], http: true },
  "views.install.commit": { title: "Install a previewed view", stability: "beta", grantableTo: ["token"], http: true },
  "themes.list": {
    title: "List themes", stability: "stable", grantableTo: ["app", "view", "token"], http: true,
    cli: { group: "theme", verb: "ls", aliases: ["list"] }, mcp: { server: "core" },
  },
  "themes.active": {
    title: "Show the applied theme", stability: "stable", grantableTo: ["app", "view", "token"], http: true,
    cli: { group: "theme", verb: "show" }, mcp: { server: "core" },
  },
  "themes.events": { title: "Follow theme changes", stability: "beta", grantableTo: ["app", "view", "token"], http: true, mcp: { server: "core", name: "themes_events_read" } },
  "themes.apply": {
    title: "Apply a theme, mode or accent", stability: "stable", grantableTo: ["view", "token"], http: true,
    cli: { group: "theme", verb: "set" },
  },
  "tokens.activity": {
    title: "Show what outside agents did", stability: "beta", grantableTo: [], http: true,
  },
  "tokens.list": { title: "List access tokens", stability: "beta", grantableTo: ["token"], http: true },
  "tokens.revoke": { title: "Revoke an access token", stability: "beta", grantableTo: ["token"], http: true },
  "terminal.tabs.list": {
    title: "List terminal tabs", stability: "stable", grantableTo: ["app", "view", "token"], http: true,
    cliExempt: "served by the existing `matrix shell list`",
    mcp: { server: "core" },
  },
  "terminal.tab.attach": {
    title: "Attach to a terminal tab", stability: "beta", grantableTo: ["app", "view", "token"], http: true,
  },
  "terminal.events": {
    title: "Follow terminal tab changes", stability: "beta", grantableTo: ["app", "view", "token"], http: true,
    mcp: { server: "core", name: "terminal_events_read" },
  },
} as const satisfies Partial<Record<AppOsOperationName, PublicApiBinding>>;
const bindings = { ...coreBindings, ...DOMAIN_BINDINGS };

export type PublicApiOperationName = keyof typeof bindings;
export const PUBLIC_API_BINDINGS: Readonly<Record<PublicApiOperationName, PublicApiBinding>> = bindings;

export function isPublicApiOperationName(name: unknown): name is PublicApiOperationName {
  return typeof name === "string" && Object.hasOwn(bindings, name);
}

export const MCP_TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/** `mcp.name`, or the operation name with `.` as `_`. */
export function mcpToolName(operation: string, binding: Pick<PublicApiBinding, "mcp">): string {
  return binding.mcp?.name ?? operation.replaceAll(".", "_");
}

export function cliCommandOf(binding: Pick<PublicApiBinding, "cli">): string | null {
  return binding.cli ? `${binding.cli.group} ${binding.cli.verb}` : null;
}

/**
 * Every problem with a binding table, empty when it is sound. Used by the
 * contract test and at gateway startup.
 */
export function findPublicApiBindingProblems(table: Readonly<Record<string, PublicApiBinding>>): string[] {
  const problems: string[] = [];
  const entries = Object.entries(table);
  if (entries.length === 0) problems.push("No bindings");
  const commands = new Map<string, string>();
  const tools = new Map<string, string>();
  for (const [name, binding] of entries) {
    if (!isAppOsOperationName(name)) {
      problems.push(`${name}: not an operation`);
      continue;
    }
    if ((APP_OS_OPERATIONS[name] as AppOsOperation).target === "host") problems.push(`${name}: host operations have no public binding`);
    if (binding.stability === "stable" && !binding.cli && !binding.cliExempt?.trim()) problems.push(`${name}: stable without cli or cliExempt`);
    const command = cliCommandOf(binding);
    if (command) {
      const names = [command, ...(binding.cli?.aliases ?? []).map((alias) => `${binding.cli!.group} ${alias}`)];
      for (const each of names) {
        const other = commands.get(each);
        if (other) problems.push(`${name}: CLI command "${each}" also used by ${other}`);
        else commands.set(each, name);
      }
    }
    if (binding.mcp) {
      const tool = mcpToolName(name, binding);
      if (!MCP_TOOL_NAME_PATTERN.test(tool)) problems.push(`${name}: MCP tool name "${tool}" is invalid`);
      const other = tools.get(tool);
      if (other) problems.push(`${name}: MCP tool "${tool}" also used by ${other}`);
      else tools.set(tool, name);
    }
  }
  return problems;
}
