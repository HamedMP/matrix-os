import { execFile } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod/v4";
import {
  AgentModelOptionSchema,
  ProviderModelReferenceSchema,
  type AgentModelOption,
} from "@matrix-os/contracts";
import { CodexExecutableSchema, codexExecutableDependencies } from "./coding-agents/codex-executable.js";
import { createDetectionCache, credentialFileFingerprint, executableFingerprint } from "./agent-detection-cache.js";
import { homedir } from "node:os";
import { nativeCodexLaunchPolicy, type NativeCodexSubscriptionLaunch } from "./coding-agents/native-codex-launch-policy.js";
import { CODEX_APP_SERVER_CONTRACT, verifiedCodexWorkspaceVersion } from "./coding-agents/codex-app-server-version.js";
import { CODEX_CONTROL_SOCKET_MAX_BYTES } from "./coding-agents/codex-control-path.mjs";
import { MATRIX_COMPANY_DRIVE_TOOLS, MATRIX_CORE_MCP_CALL_TOOLS, MATRIX_CORE_MCP_DISCOVERY_TOOLS, MATRIX_MEMORY_REMEMBER_TOOLS, MATRIX_INTEGRATION_READ_TOOLS, MATRIX_CUSTOM_MCP_DISCOVERY_TOOLS, MATRIX_CUSTOM_MCP_TOOLS, MATRIX_MCP_RUN_TOKEN_ENV, codexMatrixMcpConfigArgs, matrixMcpConfig } from "./chat/matrix-mcp-launch.js";
import { MATRIX_INTEGRATION_DISCOVERY_TOOLS, MATRIX_INTEGRATION_ACTION_TOOLS } from "./chat/integration-tool-authority.js";
import { INTEGRATION_READ_GUIDANCE } from "./chat/integration-read-guidance.js";
import { buildClaudeChatOrientation, buildMatrixAgentOrientation } from "../../contracts/matrix-agent-orientation.mjs";
import { openCodeExecutablePresent, openCodeOwnerDisabled } from "./ai-providers/opencode-discovery-policy.js";

export const SupportedAgentSchema = z.enum(["claude", "codex", "opencode", "pi"]);
export type SupportedAgent = z.infer<typeof SupportedAgentSchema>;

export type AgentAuthState = "unknown" | "ok" | "required" | "error";
export type AgentInstallState = "installed" | "missing" | "unknown";
export type AgentWorkspaceCompatibility = "compatible" | "unsupported" | "not_applicable" | "unknown";

export interface AgentStatus {
  id: SupportedAgent;
  command: string;
  displayName: string;
  installState: AgentInstallState;
  installed: boolean | null;
  authState: AgentAuthState;
  workspaceCompatibility: AgentWorkspaceCompatibility;
  version?: string;
  errorCode: string | null;
  /** Local CLI configuration mode only; never a remote-authentication claim. */
  credentialMode?: "chatgpt" | "api_key" | "unknown";
}

export interface CodexLocalCredentialObservation {
  accessSourceId: string;
  state: "present_unverified" | "absent" | "unknown";
  checkedAt: string | null;
  staleAfter: string | null;
}

export interface AgentLaunchSandbox {
  enabled: boolean;
  mode?: "read-only" | "workspace-write" | "danger-full-access";
  writableRoots?: string[];
  denyWriteRoots?: string[];
  adminOverride?: boolean;
}

export interface AgentLaunchInput {
  agent: SupportedAgent;
  cwd: string;
  prompt?: string;
  model?: string;
  modelOptions?: AgentModelOption[];
  mode?: "default" | "plan" | "review" | "full_access";
  sandbox?: AgentLaunchSandbox;
  approvalPolicy?: "untrusted" | "on-request" | "on-failure" | "never";
  runtimeHome?: string;
  providerEventPath?: string;
  /** Required with providerEventPath: resolved once by codexProviderControlPath. */
  providerControlPath?: string;
  providerThreadId?: string;
  /** Credential-free bootstrap nonce, supplied only by internal Chat admission. */
  codexBrowserAttemptId?: string;
  /** Internal enablement only; no source authority or proof is serialized. */
  codexRoutinePrivate?: true;
  codexExecutable?: string;
  /** Server-owned exact native admission only; never accepted from renderer DTOs. */
  nativeCodexSubscription?: NativeCodexSubscriptionLaunch;
  claudePermissionMode?: "default" | "acceptEdits" | "plan" | "auto" | "dontAsk" | "bypassPermissions";
  claudeOutputFormat?: "stream-json";
  claudeIncludePartialMessages?: boolean;
  matrixCustomMcp?: boolean;
  matrixDriveContext?: boolean;
  matrixIntegrationRead?: boolean;
  matrixCustomMcpScope?: "call" | "discovery" | "chat_call" | "chat_discovery" | "preview_drive_call";
  /** Server-issued run capability for the Matrix Core MCP server (Codex); never a renderer DTO. */
  matrixCoreMcp?: { scope: "call" | "discovery"; token: string };
}

export interface AgentLaunchSpec {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** False means the final child must use only env, without parent inheritance. */
  inheritEnv?: boolean;
}

type CommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; env?: Record<string, string>; inheritEnv?: false },
) => Promise<{ stdout: string; stderr: string }>;

const execFileAsync = promisify(execFile);
const DETECT_TIMEOUT_MS = 5_000;
const DETECT_CACHE_TTL_MS = 5_000;
/** A recent probe scan may answer at once (with a background refresh) for this long. */
const DETECT_STALE_WINDOW_MS = 5 * 60_000;
const ProviderEventPathSchema = z.string()
  .trim()
  .min(1)
  .max(4096)
  .refine(isAbsolute)
  .regex(/^[^\u0000\r\n]+\.jsonl$/);
const CODEX_APP_SERVER_RUNNER_PATH = fileURLToPath(
  new URL("./coding-agents/codex-app-server-runner.mjs", import.meta.url),
);
const CodexAppServerConfigSchema = z.object({
  routinePrivate: z.literal(true).optional(),
  nativeSubscription: z.literal(true).optional(),
  expectedNativePrincipal: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expectedNativeConsent: z.object({ revision: z.number().int().nonnegative(),
    harnessInstanceId: z.string().min(1).max(128), accountId: z.string().min(1).max(128),
    configurationFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict().optional(),
  prompt: z.string().trim().min(1).max(64 * 1024),
  controlPath: z.string().max(4096).refine(isAbsolute).regex(/^[^\u0000\r\n]+\.sock$/)
    .refine((value) => Buffer.byteLength(value, "utf8") <= CODEX_CONTROL_SOCKET_MAX_BYTES),
  providerThreadId: z.string().trim().min(1).max(512).optional(),
  browserAttemptId: z.uuid().optional(),
  approvalPolicy: z.enum(["untrusted", "on-request", "never"]),
  sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]),
  writableRoots: z.array(z.string().min(1).max(4096).refine(isAbsolute)).max(20),
  model: ProviderModelReferenceSchema.optional(),
  effort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]).optional(),
  serviceTier: z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/).optional(),
}).strict();

function modelOption(input: AgentLaunchInput, id: string): string | undefined {
  const parsed = z.array(AgentModelOptionSchema).max(32).safeParse(input.modelOptions ?? []);
  if (!parsed.success) throw new Error("Model options are invalid");
  const value = parsed.data.find((option) => option.id === id)?.value;
  return typeof value === "string" ? value : undefined;
}

const AGENTS: Record<SupportedAgent, { command: string; displayName: string }> = {
  claude: { command: "claude", displayName: "Claude" },
  codex: { command: "codex", displayName: "Codex" },
  opencode: { command: "opencode", displayName: "OpenCode" },
  pi: { command: "pi", displayName: "Pi" },
};

const defaultRunCommand: CommandRunner = async (command, args, options) => {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: options.cwd,
    timeout: options.timeout,
    encoding: "utf-8",
    maxBuffer: 1024 * 1024,
    env: options.inheritEnv === false ? options.env : { ...process.env, ...options.env },
  });
  return { stdout, stderr };
};

function firstLine(value: string): string | undefined {
  const line = value.split("\n").map((part) => part.trim()).find(Boolean);
  return line || undefined;
}

function promptArgs(prompt?: string): string[] {
  if (!prompt || prompt.length === 0) return [];
  return ["--", prompt];
}

function matrixNodePrefix(): string {
  const configured = process.env.MATRIX_NODE_PREFIX?.trim();
  return configured && configured.length > 0 ? configured : "/opt/matrix/runtime/node";
}

function pathWithMatrixAgentBins(runtimeHome: string, nodePrefix = matrixNodePrefix()): string {
  const preferred = [`${runtimeHome}/.local/bin`, `${nodePrefix}/bin`];
  const current = (process.env.PATH ?? "").split(":").filter(Boolean);
  return [
    ...preferred,
    ...current.filter((entry) => !preferred.includes(entry)),
  ].join(":");
}

export function buildAgentRuntimeEnvironment(runtimeHome?: string): Record<string, string> {
  const executionEnv: Record<string, string> = {};
  if (process.env.MATRIX_CODEX_SEND_TIMINGS === "1") executionEnv.MATRIX_CODEX_SEND_TIMINGS = "1";
  for (const key of ["MATRIX_CODEX_TOOL_DEADLINE_MS", "MATRIX_CODEX_COMMAND_DEADLINE_MS", "MATRIX_CODEX_NO_PROGRESS_MS", "MATRIX_CODEX_TURN_DEADLINE_MS"]) {
    const value = Number(process.env[key]);
    if (Number.isSafeInteger(value) && value > 0 && value <= 86_400_000) {
      executionEnv[key] = String(value);
    }
  }
  if (!runtimeHome) return executionEnv;
  const nodePrefix = matrixNodePrefix();
  return {
    ...executionEnv,
    HOME: runtimeHome,
    MATRIX_HOME: runtimeHome,
    MATRIX_NODE_PREFIX: nodePrefix,
    PATH: pathWithMatrixAgentBins(runtimeHome, nodePrefix),
  };
}

function codexSandboxArgs(sandbox?: AgentLaunchSandbox): string[] {
  if (!sandbox) {
    throw new Error("Codex sandbox preflight is required");
  }
  if (!sandbox.enabled) {
    if (sandbox.adminOverride === true) {
      return ["--dangerously-bypass-approvals-and-sandbox"];
    }
    throw new Error("Codex sandbox preflight is required");
  }
  const mode = sandbox.mode ?? "workspace-write";
  const args = ["--sandbox", mode];
  if (mode === "workspace-write") {
    for (const root of sandbox.writableRoots ?? []) {
      args.push("--add-dir", root);
    }
  }
  return args;
}

const ClaudePermissionModeSchema = z.enum(["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]);
const ClaudeEditPermissionRuleSchema = z.string()
  .trim()
  .min(1)
  .max(4128)
  .regex(/^Edit\(\/\/[^)\r\n]+\/\*\*\)$/);
const ClaudeAllowRuleSchema = z.union([
  ClaudeEditPermissionRuleSchema,
  z.enum(MATRIX_CUSTOM_MCP_TOOLS),
  z.enum(MATRIX_CORE_MCP_DISCOVERY_TOOLS),
  z.enum(MATRIX_CORE_MCP_CALL_TOOLS),
  z.enum(MATRIX_MEMORY_REMEMBER_TOOLS),
  z.enum(MATRIX_INTEGRATION_DISCOVERY_TOOLS),
  z.enum(MATRIX_COMPANY_DRIVE_TOOLS),
  z.enum(MATRIX_INTEGRATION_READ_TOOLS),
]);
const ClaudeLaunchSettingsSchema = z.object({
  permissions: z.object({
    // Twenty writable roots plus fixed built-in, Custom MCP, Core MCP and company Drive wrappers.
    allow: z.array(ClaudeAllowRuleSchema).max(33).optional(),
    ask: z.array(z.enum(MATRIX_INTEGRATION_ACTION_TOOLS)).max(4).optional(),
    deny: z.array(z.enum(["Edit", "Write", "NotebookEdit"])).max(3).optional(),
  }).strict().optional(),
  sandbox: z.object({
    enabled: z.boolean(),
    failIfUnavailable: z.literal(true).optional(),
    autoAllowBashIfSandboxed: z.boolean().optional(),
    allowUnsandboxedCommands: z.literal(false).optional(),
    filesystem: z.object({
      allowWrite: z.array(z.string().trim().min(1).max(4096)).max(20).optional(),
      denyWrite: z.array(z.string().trim().min(1).max(4096)).max(20).optional(),
    }).strict().optional(),
  }).strict(),
}).strict();

const ClaudeWritableRootSchema = z.string()
  .trim()
  .min(1)
  .max(4096)
  .regex(/^\/[^*?[\]{}()\\\u0000\r\n]*$/);

function claudeEditPermissionRule(root: string): string {
  const absoluteRoot = ClaudeWritableRootSchema.parse(root).replace(/\/+$/, "");
  if (!absoluteRoot) throw new Error("Claude writable root is invalid");
  return ClaudeEditPermissionRuleSchema.parse(`Edit(/${absoluteRoot}/**)`);
}

function claudePermissionMode(input: AgentLaunchInput): z.infer<typeof ClaudePermissionModeSchema> {
  if (input.claudePermissionMode) return ClaudePermissionModeSchema.parse(input.claudePermissionMode);
  if (input.mode === "plan" || input.mode === "review") return "plan";
  if (input.approvalPolicy === "on-failure") {
    throw new Error("Claude approval policy is unavailable");
  }
  if (
    input.approvalPolicy === "never" &&
    (input.sandbox?.mode === "danger-full-access" || input.sandbox?.enabled === false)
  ) {
    return "bypassPermissions";
  }
  if (
    input.sandbox?.enabled === true &&
    input.sandbox.mode !== "danger-full-access" &&
    (input.approvalPolicy === "on-request" || input.approvalPolicy === "never")
  ) {
    return "dontAsk";
  }
  return "default";
}

function claudeLaunchSettings(input: AgentLaunchInput): z.infer<typeof ClaudeLaunchSettingsSchema> {
  const sandbox = input.sandbox;
  if (!sandbox) {
    throw new Error("Claude sandbox preflight is required");
  }
  const readOnlyMode = input.mode === "plan" || input.mode === "review"
    || sandbox.mode === "read-only" || claudePermissionMode(input) === "plan";
  if (!readOnlyMode && (!sandbox.enabled || sandbox.mode === "danger-full-access")) {
    return ClaudeLaunchSettingsSchema.parse({ sandbox: { enabled: false } });
  }

  const mode = readOnlyMode
    ? "read-only"
    : sandbox.mode ?? "workspace-write";
  const scopedEdits =
    (input.approvalPolicy === "on-request" || input.approvalPolicy === "never") &&
    input.mode !== "plan" &&
    input.mode !== "review";
  const previewDrive = input.matrixCustomMcpScope === "preview_drive_call";
  const chatIntegrations = input.matrixCustomMcpScope?.startsWith("chat_") === true || previewDrive;
  const mcpTools = input.matrixCustomMcp
    ? [...(input.matrixIntegrationRead && !chatIntegrations ? MATRIX_INTEGRATION_READ_TOOLS : []), ...(!previewDrive && input.matrixDriveContext ? MATRIX_COMPANY_DRIVE_TOOLS : []), ...(previewDrive ? [MATRIX_INTEGRATION_DISCOVERY_TOOLS[0], MATRIX_INTEGRATION_DISCOVERY_TOOLS[2]]
      : chatIntegrations ? MATRIX_INTEGRATION_DISCOVERY_TOOLS : []), ...(previewDrive ? [] : mode === "read-only" || claudePermissionMode(input) === "default"
      ? [...MATRIX_CUSTOM_MCP_DISCOVERY_TOOLS, ...MATRIX_CORE_MCP_DISCOVERY_TOOLS]
      : [...MATRIX_CUSTOM_MCP_TOOLS, ...MATRIX_CORE_MCP_DISCOVERY_TOOLS, ...MATRIX_CORE_MCP_CALL_TOOLS]),
      // memory_remember only where the run's grant is an action grant; Plan, review and read-only runs never get it.
      ...(previewDrive || mode === "read-only" || input.matrixCustomMcpScope === "discovery" || input.matrixCustomMcpScope === "chat_discovery"
        ? [] : MATRIX_MEMORY_REMEMBER_TOOLS)]
    : [];
  if (mode === "read-only") {
    return ClaudeLaunchSettingsSchema.parse({
      permissions: { ...(mcpTools.length ? { allow: mcpTools } : {}), deny: ["Edit", "Write", "NotebookEdit"] },
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
        filesystem: { denyWrite: sandbox.denyWriteRoots ?? [input.cwd] },
      },
    });
  }

  return ClaudeLaunchSettingsSchema.parse({
    permissions: scopedEdits
      ? {
          allow: [...(sandbox.writableRoots ?? []).map(claudeEditPermissionRule), ...mcpTools],
          ...(chatIntegrations ? { ask: previewDrive ? [MATRIX_INTEGRATION_ACTION_TOOLS[0]] : [...MATRIX_INTEGRATION_ACTION_TOOLS] } : {}),
        }
      : { ...(mcpTools.length ? { allow: mcpTools } : {}), deny: ["Edit", "Write", "NotebookEdit"] },
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: sandbox.writableRoots ?? [] },
    },
  });
}

function claudeLaunchArgs(input: AgentLaunchInput): string[] {
  const permissionMode = ClaudePermissionModeSchema.parse(claudePermissionMode(input));
  const settings = JSON.stringify(claudeLaunchSettings(input));
  const discoveryOnly = input.mode === "plan" || input.mode === "review"
    || input.sandbox?.mode === "read-only" || permissionMode === "plan"
    || input.matrixCustomMcpScope === "discovery" || input.matrixCustomMcpScope === "chat_discovery";
  const effectiveMcpScope = input.matrixCustomMcpScope === "preview_drive_call" ? "preview_drive_call"
    : input.matrixCustomMcpScope?.startsWith("chat_") ? discoveryOnly ? "chat_discovery" : "chat_call"
    : discoveryOnly ? "discovery" : "call";
  const orientationScope = input.matrixCustomMcp && effectiveMcpScope !== "preview_drive_call"
    ? discoveryOnly ? "discovery" : "call" : "none";
  const chatLaunch = effectiveMcpScope === "chat_call" || effectiveMcpScope === "chat_discovery" || effectiveMcpScope === "preview_drive_call";
  const orientation = chatLaunch ? buildClaudeChatOrientation(orientationScope)
    : buildMatrixAgentOrientation({ surface: "claude", customMcpScope: orientationScope });
  const integrationReadGuidance = input.matrixCustomMcp && input.matrixIntegrationRead && !chatLaunch
    ? `\n\n${INTEGRATION_READ_GUIDANCE}` : "";
  return [
    "--setting-sources",
    "",
    "--settings",
    settings,
    "--permission-mode",
    permissionMode,
    "--strict-mcp-config",
    ...(input.runtimeHome ? ["--append-system-prompt", orientation + integrationReadGuidance] : []),
    ...(input.matrixCustomMcp ? ["--mcp-config", matrixMcpConfig(effectiveMcpScope, input.matrixDriveContext, input.matrixIntegrationRead)] : []),
    "--no-chrome",
    ...(input.model ? ["--model", input.model] : []),
    ...(modelOption(input, "effort") ? ["--effort", modelOption(input, "effort")!] : []),
    ...(input.prompt ? ["--print"] : []),
    ...(input.claudeOutputFormat ? ["--output-format", input.claudeOutputFormat, "--verbose"] : []),
    ...(input.claudeIncludePartialMessages ? ["--include-partial-messages"] : []),
    ...promptArgs(input.prompt),
  ];
}

function authStatusArgs(agent: Extract<SupportedAgent, "claude" | "codex">): string[] {
  return agent === "codex" ? ["login", "status"] : ["auth", "status"];
}

function commandErrorCode(err: unknown): unknown {
  return err && typeof err === "object" ? (err as { code?: unknown }).code : undefined;
}

function isExecutableMissingError(err: unknown): boolean {
  return commandErrorCode(err) === "ENOENT";
}

function isAuthenticationRequiredError(err: unknown): boolean {
  return typeof commandErrorCode(err) === "number";
}

function codexStatusOutput(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const output = err as { stdout?: unknown; stderr?: unknown };
  const lines = [output.stdout, output.stderr]
    .filter((value): value is string => typeof value === "string")
    .flatMap((value) => value.split(/\r?\n/))
    .map((value) => value.trim())
    .filter(Boolean);
  return lines.length === 1 ? lines[0] : undefined;
}

function codexCredentialMode(output: { stdout: string; stderr: string }): NonNullable<AgentStatus["credentialMode"]> {
  const line = codexStatusOutput(output);
  if (line === "Logged in using ChatGPT") return "chatgpt";
  if (line?.startsWith("Logged in using an API key")) return "api_key";
  return "unknown";
}

function workspaceCompatibility(
  id: SupportedAgent,
  version: string | undefined,
): AgentWorkspaceCompatibility {
  if (id !== "codex") return "not_applicable";
  return verifiedCodexWorkspaceVersion(version) ? "compatible" : "unsupported";
}

function unavailableAgentStatus(
  id: SupportedAgent,
  state: Exclude<AgentInstallState, "installed">,
): AgentStatus {
  const config = AGENTS[id];
  return {
    id,
    command: config.command,
    displayName: config.displayName,
    installState: state,
    installed: state === "missing" ? false : null,
    authState: "unknown",
    workspaceCompatibility: id === "codex" ? "unknown" : "not_applicable",
    errorCode: state === "missing" ? "agent_missing" : "agent_check_failed",
  };
}

function codexModeArgs(mode?: AgentLaunchInput["mode"]): string[] {
  return mode === "review" ? ["review"] : [];
}

function codexPrompt(prompt: string | undefined, mode?: AgentLaunchInput["mode"]): string | undefined {
  if (mode !== "plan") return prompt;
  const planPrefix = "Plan the work first. Do not modify files until the plan is clear.";
  return prompt ? `${planPrefix}\n\n${prompt}` : planPrefix;
}

function codexAppServerConfig(input: AgentLaunchInput): z.infer<typeof CodexAppServerConfigSchema> {
  codexSandboxArgs(input.sandbox);
  const sandbox = input.sandbox;
  const mode = sandbox?.enabled === false
    ? "danger-full-access"
    : sandbox?.mode ?? "workspace-write";
  return CodexAppServerConfigSchema.parse({
    ...(input.codexRoutinePrivate ? { routinePrivate: true } : {}),
    ...(input.nativeCodexSubscription ? { nativeSubscription: true, expectedNativePrincipal: input.nativeCodexSubscription.expectedPrincipalFingerprint,
      expectedNativeConsent: { revision: input.nativeCodexSubscription.expectedConsentRevision,
        harnessInstanceId: input.nativeCodexSubscription.expectedHarnessInstanceId, accountId: input.nativeCodexSubscription.expectedAccountId,
        configurationFingerprint: input.nativeCodexSubscription.expectedConfigurationFingerprint } } : {}),
    prompt: codexPrompt(input.prompt, input.mode),
    controlPath: input.providerControlPath,
    ...(input.providerThreadId ? { providerThreadId: input.providerThreadId } : {}),
    ...(input.codexBrowserAttemptId ? { browserAttemptId: input.codexBrowserAttemptId } : {}),
    approvalPolicy: input.approvalPolicy === "on-failure"
      ? "on-request"
      : input.approvalPolicy ?? "never",
    sandbox: mode,
    writableRoots: mode === "workspace-write" ? sandbox?.writableRoots ?? [] : [],
    ...(input.model ? { model: input.model } : {}),
    ...(modelOption(input, "effort") ? { effort: modelOption(input, "effort") } : {}),
    ...(modelOption(input, "service_tier") ? { serviceTier: modelOption(input, "service_tier") } : {}),
  });
}

const MatrixCoreMcpLaunchSchema = z.object({
  scope: z.enum(["call", "discovery"]),
  token: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

/** Codex receives the scoped stdio server; the bearer travels only in the child environment. */
function codexCoreMcp(input: AgentLaunchInput, env: Record<string, string>): string[] {
  if (!input.matrixCoreMcp) return [];
  const core = MatrixCoreMcpLaunchSchema.parse(input.matrixCoreMcp);
  env[MATRIX_MCP_RUN_TOKEN_ENV] = core.token;
  env.MATRIX_MCP_HARNESS = "codex";
  return codexMatrixMcpConfigArgs(core.scope);
}

function prepareAgentLaunch(input: AgentLaunchInput) {
  const parsed = SupportedAgentSchema.parse(input.agent);
  const command = parsed === "codex" && input.codexExecutable
    ? CodexExecutableSchema.parse(input.codexExecutable)
    : AGENTS[parsed].command;
  const baseEnv = buildAgentRuntimeEnvironment(input.runtimeHome);
  const nativePolicy = input.nativeCodexSubscription ? nativeCodexLaunchPolicy(input, baseEnv) : undefined;
  return { parsed, command, env: nativePolicy?.env ?? baseEnv, nativePolicy };
}

export function buildAgentLaunch(input: AgentLaunchInput, expectedCodexVersion?: string): AgentLaunchSpec {
  return buildPreparedAgentLaunch(input, prepareAgentLaunch(input), expectedCodexVersion);
}

function buildPreparedAgentLaunch(
  input: AgentLaunchInput,
  { parsed, command, env, nativePolicy }: ReturnType<typeof prepareAgentLaunch>,
  expectedCodexVersion?: string,
): AgentLaunchSpec {
  const coreArgs = parsed === "codex" ? codexCoreMcp(input, env) : [];
  switch (parsed) {
    case "claude":
      return { command, args: claudeLaunchArgs(input), cwd: input.cwd, env };
    case "codex":
      {
        const args = [
          ...coreArgs,
          "--ask-for-approval",
          input.approvalPolicy ?? "never",
          ...codexSandboxArgs(input.sandbox),
          "exec",
          "--skip-git-repo-check",
          ...codexModeArgs(input.mode),
          ...promptArgs(codexPrompt(input.prompt, input.mode)),
        ];
        if (!input.providerEventPath) return { command, args, cwd: input.cwd, env };
        if (!expectedCodexVersion) throw new Error("Codex provider version is not verified");
        const providerEventPath = ProviderEventPathSchema.parse(input.providerEventPath);
        const appServerConfig = Buffer.from(
          JSON.stringify(codexAppServerConfig(input)),
          "utf8",
        ).toString("base64");
        return {
          command: process.execPath,
          args: [
            CODEX_APP_SERVER_RUNNER_PATH,
            providerEventPath,
            expectedCodexVersion,
            command,
            ...(nativePolicy?.args ?? []),
            ...coreArgs,
            appServerConfig,
          ],
          cwd: input.cwd,
          env,
          ...(nativePolicy ? { inheritEnv: false } : {}),
        };
      }
    case "opencode":
      return { command, args: ["run", ...promptArgs(input.prompt)], cwd: input.cwd, env };
    case "pi":
      return { command, args: promptArgs(input.prompt), cwd: input.cwd, env };
  }
}

export function createAgentLauncher(options: {
  runCommand?: CommandRunner;
  cwd?: string;
  runtimeHome?: string;
  codexExecutable?: string;
  now?: () => number;
  openCodeDisabled?: () => Promise<boolean>;
} = {}) {
  const runCommand = options.runCommand ?? defaultRunCommand;
  const cwd = options.cwd ?? process.cwd();
  const detectEnv = buildAgentRuntimeEnvironment(options.runtimeHome);
  const runtimeHome = options.runtimeHome;
  const openCodeDisabled = options.openCodeDisabled ?? (runtimeHome ? () => openCodeOwnerDisabled(runtimeHome) : undefined);
  const codexHome = process.env.CODEX_HOME;
  const now = options.now ?? Date.now;
  type DetectionResult = { agents: AgentStatus[] };

  function commandFor(id: SupportedAgent): string {
    return id === "codex" && options.codexExecutable
      ? CodexExecutableSchema.parse(options.codexExecutable)
      : AGENTS[id].command;
  }

  async function readVersion(
    command: string, directory: string, env: Record<string, string>, inheritEnv?: false,
  ): Promise<string | undefined> {
    const { stdout, stderr } = await runCommand(command, ["--version"], {
      cwd: directory, timeout: DETECT_TIMEOUT_MS, env, inheritEnv,
    });
    return firstLine(stdout) ?? firstLine(stderr);
  }

  async function probeInstallation(id: SupportedAgent): Promise<AgentStatus> {
    const config = AGENTS[id];
    try {
      const command = commandFor(id);
      const skipVersion = id === "opencode" && openCodeDisabled !== undefined && await openCodeDisabled();
      if (skipVersion && !await openCodeExecutablePresent(command, detectEnv.PATH ?? process.env.PATH ?? "")) {
        return unavailableAgentStatus(id, "missing");
      }
      const version = skipVersion ? undefined : await readVersion(command, cwd, detectEnv);
      const compatibility = workspaceCompatibility(id, version);
      return {
        id,
        command: config.command,
        displayName: config.displayName,
        installState: "installed",
        installed: true,
        authState: "unknown",
        workspaceCompatibility: compatibility,
        version,
        errorCode: compatibility === "unsupported" ? "agent_version_unsupported" : null,
      };
    } catch (err: unknown) {
      const state = isExecutableMissingError(err) ? "missing" : "unknown";
      console.warn(`[agent-launcher] ${config.command} installation probe failed:`, state);
      return unavailableAgentStatus(id, state);
    }
  }

  async function probeCredentials(
    id: Extract<SupportedAgent, "claude" | "codex">,
  ): Promise<AgentStatus> {
    const installation = await probeInstallation(id);
    if (installation.installState !== "installed") return installation;
    if (installation.workspaceCompatibility === "unsupported") {
      return { ...installation, authState: "error" };
    }

    try {
      const result = await runCommand(commandFor(id), authStatusArgs(id), {
        cwd,
        timeout: DETECT_TIMEOUT_MS,
        env: detectEnv,
      });
      return {
        ...installation, authState: "ok", errorCode: null,
        ...(id === "codex" ? { credentialMode: codexCredentialMode(result) } : {}),
      };
    } catch (err: unknown) {
      if (isExecutableMissingError(err)) return unavailableAgentStatus(id, "missing");
      const authRequired = id === "codex"
        ? typeof commandErrorCode(err) === "number" && codexStatusOutput(err) === "Not logged in"
        : isAuthenticationRequiredError(err);
      if (authRequired) {
        console.warn(`[agent-launcher] ${AGENTS[id].command} credential probe failed: auth_required`);
        return { ...installation, authState: "required", errorCode: "agent_auth_required" };
      }
      console.warn(`[agent-launcher] ${AGENTS[id].command} credential probe failed: check_failed`);
      return { ...installation, authState: "error", errorCode: "agent_check_failed" };
    }
  }

  // Transient probe failures are re-probed synchronously; definite answers
  // (installed, missing, signed in, signed out) may be served while refreshing.
  const servableWhenStale = (result: DetectionResult) => result.agents.every(agent =>
    agent.installState !== "unknown" && agent.authState !== "error" && agent.workspaceCompatibility !== "unsupported");
  const codexDependencies = codexExecutableDependencies(options.codexExecutable ?? "", detectEnv.MATRIX_NODE_PREFIX);
  const probedExecutables = () => executableFingerprint(SupportedAgentSchema.options.map(commandFor), codexDependencies);
  const installationScans = createDetectionCache<DetectionResult>({
    scan: () => Promise.all(SupportedAgentSchema.options.map(probeInstallation)).then((agents) => ({ agents })),
    now, freshMs: DETECT_CACHE_TTL_MS, staleMs: DETECT_STALE_WINDOW_MS, servableWhenStale,
    fingerprint: probedExecutables, label: "installation probe",
  });
  const credentialFiles = () => {
    const home = detectEnv.HOME ?? process.env.HOME ?? homedir();
    return [join(codexHome ?? join(home, ".codex"), "auth.json"), join(home, ".claude", ".credentials.json"), join(home, ".claude.json")];
  };
  const credentialScans = createDetectionCache<DetectionResult>({
    scan: () => Promise.all([probeCredentials("claude"), probeCredentials("codex")]).then((agents) => ({ agents })),
    now, freshMs: DETECT_CACHE_TTL_MS, staleMs: DETECT_STALE_WINDOW_MS, servableWhenStale,
    // Executables plus credential files: never serve a stale "signed in" after a logout outside Matrix.
    fingerprint: async () => {
      const [executables, credentials] = await Promise.all([
        executableFingerprint([commandFor("claude"), commandFor("codex")], codexDependencies), credentialFileFingerprint(credentialFiles()),
      ]);
      return executables === null || credentials === null ? null : `${executables}#${credentials}`;
    },
    label: "credential probe",
  });

  async function detectAgentInstallations(): Promise<DetectionResult> {
    return installationScans.read();
  }

  async function detectAgentCredentials(): Promise<DetectionResult> {
    return credentialScans.read();
  }

  function invalidateCredentialDetection(): void {
    credentialScans.invalidate();
  }

  async function observeCodexLocalCredential(input: {
    executable: string;
    runtimeHome: string;
    codexHome?: string;
    accessSourceId: string;
  }): Promise<CodexLocalCredentialObservation> {
    const unknown: CodexLocalCredentialObservation = {
      accessSourceId: "owner_openai_profile", state: "unknown", checkedAt: null, staleAfter: null,
    };
    // This observation applies only to the exact CLI context the gateway uses
    // for the selected owner profile. A configured key is a different source.
    if (input.accessSourceId !== "owner_openai_profile"
      || !options.codexExecutable
      || input.executable !== commandFor("codex")
      || input.runtimeHome !== detectEnv.HOME
      || input.codexHome !== codexHome
      || process.env.CODEX_HOME !== codexHome) return unknown;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const detected = await Promise.race([
        // Local evidence is a five-second receipt: never answer it from a stale scan.
        credentialScans.read("fresh"),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Codex local observation timed out")), DETECT_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
      const status = detected.agents.find((agent) => agent.id === "codex");
      const cached = credentialScans.current();
      const expiresAt = cached ? cached.verifiedAt + DETECT_CACHE_TTL_MS : 0;
      if (!status || !cached || cached.result !== detected || now() >= expiresAt
        || status.workspaceCompatibility !== "compatible") return unknown;
      const checkedAt = new Date(cached.verifiedAt).toISOString();
      const staleAfter = new Date(expiresAt).toISOString();
      if (status.authState === "ok" && status.credentialMode === "chatgpt") {
        return { accessSourceId: "owner_openai_profile", state: "present_unverified", checkedAt, staleAfter };
      }
      if (status.authState === "required") {
        return { accessSourceId: "owner_openai_profile", state: "absent", checkedAt, staleAfter };
      }
      return unknown;
    } catch (error: unknown) {
      console.warn("[agent-launcher] Codex local observation failed:", error instanceof Error ? error.name : "UnknownError");
      return unknown;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    detectAgentInstallations,
    detectAgentCredentials,
    observeCodexLocalCredential,
    invalidateCredentialDetection,
    /** @deprecated Use detectAgentInstallations for executable availability. */
    detectAgents: detectAgentInstallations,

    async buildLaunch(input: AgentLaunchInput): Promise<AgentLaunchSpec> {
      const launchInput = {
        ...input,
        runtimeHome: input.runtimeHome ?? options.runtimeHome,
        codexExecutable: input.codexExecutable ?? options.codexExecutable,
      };
      const prepared = prepareAgentLaunch(launchInput);
      if (prepared.parsed !== "codex" || !launchInput.providerEventPath) {
        return buildPreparedAgentLaunch(launchInput, prepared);
      }
      // Use the environment the runner will inherit. The runner checks the
      // same version again before spawning app-server.
      const output = await readVersion(
        prepared.command, launchInput.cwd, prepared.env, prepared.nativePolicy ? false : undefined,
      );
      const version = verifiedCodexWorkspaceVersion(output);
      if (!version || (launchInput.codexRoutinePrivate &&
        !Object.hasOwn(CODEX_APP_SERVER_CONTRACT.routineProtocolsByVersion, version))) {
        throw new Error("Codex provider version is not verified");
      }
      return buildPreparedAgentLaunch(launchInput, prepared, version);
    },
  };
}
