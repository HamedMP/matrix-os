import { chmod, mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod/v4";
import { writeUtf8FileAtomic } from "./atomic-write.js";
import { APPROVAL_HOOK_TIMEOUT_SECONDS } from "../agents/approval-bridge.js";
import {
  AgentKindSchema,
  NormalizedAgentEventSchema,
  sanitizeAgentAction,
  sanitizeAgentModel,
  sanitizeAgentStrength,
  sanitizeAgentSubtitle,
  type AgentKind,
  type NormalizedAgentEvent,
} from "./agent-session-state.js";

const AgentBridgeInputSchema = z.object({
  agent: AgentKindSchema,
  eventName: z.string().min(1).max(128),
  sessionName: z.string().min(1).max(64),
  occurredAt: z.iso.datetime({ offset: true }),
  payload: z.record(z.string(), z.unknown()),
}).strict();

export type AgentBridgeInput = z.infer<typeof AgentBridgeInputSchema>;

type JsonObject = Record<string, unknown>;

export function normalizeAgentBridgeEvents(rawInput: AgentBridgeInput): NormalizedAgentEvent[] {
  const input = AgentBridgeInputSchema.parse(rawInput);
  const payload = input.agent === "opencode"
    ? objectValue(input.payload.properties) ?? input.payload
    : input.payload;
  const type = normalizedType(input.agent, input.eventName, payload);
  if (!type) return [];

  const subtitle = supportsSubtitle(type)
    ? extractSubtitle(payload)
    : undefined;
  const action = actionForEvent(input.eventName, payload, type);
  const { model, strength } = extractAgentMetadata(payload);
  return [NormalizedAgentEventSchema.parse({
    sessionName: input.sessionName,
    agent: input.agent,
    type,
    occurredAt: input.occurredAt,
    ...(subtitle ? { subtitle } : {}),
    ...(action ? { action } : {}),
    ...(model ? { model } : {}),
    ...(strength ? { strength } : {}),
  })];
}

function normalizedType(
  agent: AgentKind,
  eventName: string,
  payload: JsonObject,
): NormalizedAgentEvent["type"] | null {
  if (agent === "claude" || agent === "codex") {
    if (eventName === "SessionStart") return "session-started";
    if (eventName === "UserPromptSubmit") return "turn-started";
    if (eventName === "PermissionRequest" || eventName === "Elicitation") return "attention-requested";
    if (eventName === "Notification" && isAttentionNotification(payload)) return "attention-requested";
    if (eventName === "Stop") return "turn-completed";
    if (eventName === "SessionEnd") return "session-ended";
    if (eventName === "PostToolUse" || eventName === "PostToolUseFailure") return "action-updated";
    return null;
  }
  if (agent === "opencode") {
    if (eventName === "permission.asked") return "attention-requested";
    if (eventName === "permission.replied") return "turn-started";
    if (eventName === "session.deleted") return "session-ended";
    if (eventName === "session.idle") return "turn-completed";
    if (eventName === "tool.execute.after") return "action-updated";
    if (eventName === "message.updated") return "metadata-updated";
    if (eventName === "session.status") {
      const status = objectValue(payload.status);
      const value = stringValue(status?.type) ?? stringValue(payload.status);
      if (value === "busy" || value === "running") return "turn-started";
      if (value === "idle") return "turn-completed";
    }
    return null;
  }
  if (eventName === "before_agent_start" || eventName === "agent_start") return "turn-started";
  if (eventName === "agent_end") return "turn-completed";
  if (eventName === "tool_execution_end") return "action-updated";
  if (eventName === "session_shutdown") return "session-ended";
  if (eventName === "model_select" || eventName === "thinking_level_select") return "metadata-updated";
  return null;
}

function extractAgentMetadata(payload: JsonObject): { model?: string; strength?: string } {
  const candidates = [
    payload,
    objectValue(payload.info),
    objectValue(payload.message),
    objectValue(payload.model),
  ].filter((candidate): candidate is JsonObject => candidate !== undefined);
  let model: string | undefined;
  let strength: string | undefined;
  for (const candidate of candidates) {
    if (!model) {
      const modelObject = objectValue(candidate.model);
      const modelId = stringValue(candidate.modelID)
        ?? stringValue(candidate.model_id)
        ?? stringValue(candidate.model)
        ?? stringValue(modelObject?.id)
        ?? stringValue(modelObject?.modelID);
      const provider = stringValue(candidate.providerID)
        ?? stringValue(candidate.provider_id)
        ?? stringValue(modelObject?.provider);
      model = sanitizeAgentModel(provider && modelId && !modelId.includes("/")
        ? `${provider}/${modelId}`
        : modelId ?? "");
    }
    if (!strength) {
      strength = sanitizeAgentStrength(
        stringValue(candidate.reasoning_effort)
        ?? stringValue(candidate.reasoningEffort)
        ?? stringValue(candidate.thinking_level)
        ?? stringValue(candidate.thinkingLevel)
        ?? stringValue(candidate.strength)
        ?? stringValue(candidate.variant)
        ?? "",
      );
    }
  }
  return {
    ...(model ? { model } : {}),
    ...(strength ? { strength } : {}),
  };
}

function supportsSubtitle(type: NormalizedAgentEvent["type"]): boolean {
  return type === "turn-started" || type === "turn-completed" || type === "subtitle-updated";
}

function extractSubtitle(payload: JsonObject): string | undefined {
  const candidates = [
    payload.title,
    payload.summary,
    payload.last_assistant_message,
    payload.assistant_message,
    payload.prompt,
  ];
  for (const candidate of candidates) {
    const value = stringValue(candidate);
    if (!value) continue;
    const sentence = firstSentence(value);
    const sanitized = sanitizeAgentSubtitle(sentence);
    if (sanitized) return sanitized;
  }
  return undefined;
}

function firstSentence(value: string): string {
  const compact = value.replace(/\s+/g, " ").trim();
  const sentence = compact.match(/^.*?[.!?](?=\s|$)/)?.[0];
  return sentence ?? compact;
}

function actionForEvent(
  eventName: string,
  payload: JsonObject,
  type: NormalizedAgentEvent["type"],
): string | undefined {
  if (type === "attention-requested") return "Requested approval";
  if (type !== "action-updated") return undefined;

  const toolName = stringValue(payload.tool_name)
    ?? stringValue(payload.tool)
    ?? stringValue(objectValue(payload.tool)?.name)
    ?? stringValue(objectValue(payload.input)?.tool);
  const toolInput = objectValue(payload.tool_input)
    ?? objectValue(payload.args)
    ?? objectValue(payload.input)
    ?? {};
  const filePath = stringValue(toolInput.file_path)
    ?? stringValue(toolInput.filePath)
    ?? stringValue(toolInput.path);
  const normalizedTool = toolName?.toLowerCase();
  if (filePath && normalizedTool && ["edit", "write", "multiedit", "apply_patch"].includes(normalizedTool)) {
    return sanitizeAgentAction(`Edited ${basename(filePath)}`);
  }
  if (normalizedTool === "bash" || normalizedTool === "shell") return "Ran a terminal command";
  if (normalizedTool?.includes("task") || normalizedTool?.includes("agent")) return "Started a subagent";
  if (toolName) return sanitizeAgentAction(`Used ${toolName}`);
  return eventName === "tool_execution_end" ? "Completed a tool action" : undefined;
}

function isAttentionNotification(payload: JsonObject): boolean {
  const kind = stringValue(payload.notification_type) ?? stringValue(payload.type);
  return kind === "permission_prompt" || kind === "elicitation_dialog" || kind === "agent_needs_input";
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function objectValue(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonObject
    : undefined;
}

const CODEX_TEST_COMMAND = /^(?:(?:pnpm|npm|bun)[ \t]+(?:run[ \t]+)?test|(?:pnpm[ \t]+exec[ \t]+|bun[ \t]+x[ \t]+|npx[ \t]+)?vitest[ \t]+run)(?:[ \t]|$)/;
const CODEX_PATCH_FILE_LIMIT = 64;

/** Use fixed descriptions so the pane status cannot retain command text or patch paths. */
export function codexTerminalHookAction(eventName: string, payload: JsonObject): string | undefined {
  if ((eventName !== "PreToolUse" && eventName !== "PermissionRequest") || payload.hook_event_name !== eventName) return;
  const command = stringValue(objectValue(payload.tool_input)?.command)?.trim();
  if (!command) return;
  const approval = eventName === "PermissionRequest";
  if (payload.tool_name === "Bash") {
    if (approval) return "Wants to run a terminal command";
    return CODEX_TEST_COMMAND.test(command) ? "Running tests" : "Running a terminal command";
  }
  if (payload.tool_name !== "apply_patch") return;
  if (!approval) return "Editing files";

  const lines = command.split(/\r?\n/);
  if (lines[0] !== "*** Begin Patch" || lines.at(-1) !== "*** End Patch") return;
  const files = new Set<string>();
  for (const line of lines) {
    const path = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/.exec(line)?.[1];
    if (!path) continue;
    files.add(path);
    if (files.size > CODEX_PATCH_FILE_LIMIT) return;
  }
  if (files.size > 0) return `Wants to edit ${files.size} ${files.size === 1 ? "file" : "files"}`;
}

const HookConfigSchema = z.object({
  hooks: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))).optional(),
}).passthrough();

export interface RegisterAgentBridgesOptions {
  homePath: string;
  command?: string;
}

export interface AgentBridgeRegistrationReport {
  registered: AgentKind[];
  failed: AgentKind[];
}

export interface TryRegisterAgentBridgesOptions {
  homePath: string;
  resolveCommand?: () => string;
  register?: (options: RegisterAgentBridgesOptions) => Promise<AgentBridgeRegistrationReport>;
  warn?: (message: string, errorName: string) => void;
}

export interface ResolveAgentBridgeCommandOptions {
  environment?: NodeJS.ProcessEnv;
  execPath?: string;
  sourceCliPath?: string;
  tsxLoaderPath?: string;
}

export function resolveAgentBridgeCommand(
  options: ResolveAgentBridgeCommandOptions = {},
): string {
  const environment = options.environment ?? process.env;
  if (environment.MATRIX_AGENT_BRIDGE_COMMAND) return environment.MATRIX_AGENT_BRIDGE_COMMAND;
  if (environment.NODE_ENV === "production") return "/opt/matrix/bin/matrix-agent-bridge";

  const execPath = options.execPath ?? process.execPath;
  const sourceCliPath = options.sourceCliPath
    ?? fileURLToPath(new URL("./agent-session-bridge-cli.ts", import.meta.url));
  const tsxLoaderPath = options.tsxLoaderPath
    ?? fileURLToPath(import.meta.resolve("tsx"));
  return `${shellQuote(execPath)} --import=${shellQuote(tsxLoaderPath)} ${shellQuote(sourceCliPath)}`;
}

export async function tryRegisterAgentBridges(
  options: TryRegisterAgentBridgesOptions,
): Promise<AgentBridgeRegistrationReport | null> {
  try {
    const command = (options.resolveCommand ?? resolveAgentBridgeCommand)();
    return await (options.register ?? registerAgentBridges)({
      homePath: options.homePath,
      command,
    });
  } catch (err: unknown) {
    (options.warn ?? console.warn)(
      "[gateway] Agent session bridge registration skipped:",
      err instanceof Error ? err.name : "UnknownError",
    );
    return null;
  }
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:=+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

export async function registerAgentBridges(
  options: RegisterAgentBridgesOptions,
): Promise<AgentBridgeRegistrationReport> {
  const command = options.command ?? "/opt/matrix/bin/matrix-agent-bridge";
  const registrations: Array<{ agent: AgentKind; register: () => Promise<void> }> = [
    {
      agent: "claude",
      register: () => registerJsonHooks(join(options.homePath, ".claude", "settings.json"), "claude", command, [
        "SessionStart",
        "UserPromptSubmit",
        "PermissionRequest",
        "Elicitation",
        "Notification",
        "PostToolUse",
        "PostToolUseFailure",
        "Stop",
        "SessionEnd",
      ], true).then(() => registerJsonHooks(join(options.homePath, ".claude", "settings.json"), "claude", command, [
        // Blocking: waits for a decision from any surface, up to the hold (spec 2782 APR-1).
        "PermissionRequest",
      ], false, { suffix: " approval", timeoutSeconds: APPROVAL_HOOK_TIMEOUT_SECONDS })),
    },
    {
      agent: "codex",
      register: () => registerJsonHooks(join(options.homePath, ".codex", "hooks.json"), "codex", command, [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PermissionRequest",
        "PostToolUse",
        "Stop",
      ], false),
    },
    {
      agent: "opencode",
      register: () => writeOwnedBridgeFile(
        join(options.homePath, ".config", "opencode", "plugins", "matrix-session-metadata.js"),
        openCodePluginSource(command),
      ),
    },
    {
      agent: "pi",
      register: () => writeOwnedBridgeFile(
        join(options.homePath, ".pi", "agent", "extensions", "matrix-session-metadata.ts"),
        piExtensionSource(command),
      ),
    },
  ];
  const results = await Promise.all(registrations.map(async ({ agent, register }) => {
    try {
      await register();
      return { agent, registered: true } as const;
    } catch (error: unknown) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.warn(`[shell] failed to register ${agent} agent session bridge`, { error: errorName });
      return { agent, registered: false } as const;
    }
  }));
  return {
    registered: results.filter((result) => result.registered).map((result) => result.agent),
    failed: results.filter((result) => !result.registered).map((result) => result.agent),
  };
}

async function registerJsonHooks(
  path: string,
  agent: "claude" | "codex",
  command: string,
  events: string[],
  asynchronous: boolean,
  variant: { suffix: string; timeoutSeconds: number } = { suffix: "", timeoutSeconds: 5 },
): Promise<void> {
  const current = await readJsonIfPresent(path);
  const config = HookConfigSchema.parse(current ?? {});
  const hooks = { ...(config.hooks ?? {}) };
  for (const eventName of events) {
    const entries = [...(hooks[eventName] ?? [])];
    const codexPreTool = agent === "codex" && eventName === "PreToolUse";
    const bridgeCommand = `${command} ${agent} ${eventName}${variant.suffix}`;
    const hookCommand = codexPreTool
      ? `/bin/sh -c ${shellQuote('if [ -n "${HC_TERMINAL_ID:-}" ] && [ -z "${ZELLIJ_SESSION_NAME:-}" ]; then ' + bridgeCommand + "; fi")}`
      : bridgeCommand;
    // Exact command match (quoted), so the blocking variant and the status hook never shadow each other.
    if (!entries.some((entry) => JSON.stringify(entry).includes(JSON.stringify(hookCommand)))) {
      const matcher = codexPreTool ? "Bash|apply_patch" : eventName.includes("Tool") ? "*" : undefined;
      entries.push({
        ...(matcher ? { matcher } : {}),
        hooks: [{
          type: "command",
          command: hookCommand,
          ...(asynchronous ? { async: true } : {}),
          timeout: variant.timeoutSeconds,
        }],
      });
    }
    hooks[eventName] = entries;
  }
  await writeOwnedBridgeFile(path, `${JSON.stringify({ ...config, hooks }, null, 2)}\n`);
}

async function readJsonIfPresent(path: string): Promise<unknown | null> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function writeOwnedBridgeFile(path: string, content: string): Promise<void> {
  const directory = join(path, "..");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeUtf8FileAtomic(path, content, 0o600);
  await chmod(path, 0o600);
}

function bridgeEmitterSource(agent: AgentKind, command: string): string {
  return `import { spawn } from "node:child_process";\n\nconst command = ${JSON.stringify(command)};\nfunction emit(eventName, payload) {\n  if (!process.env.ZELLIJ_SESSION_NAME && !process.env.HC_TERMINAL_ID) return;\n  try {\n    const child = spawn("/bin/sh", ["-c", 'exec ' + command + ' "$@"', "matrix-agent-bridge", ${JSON.stringify(agent)}, eventName], {\n      env: process.env,\n      stdio: ["pipe", "ignore", "ignore"],\n      // In a herdr-core terminal the bridge writes OSC 7501 to /dev/tty, so it keeps the terminal.\n      detached: !process.env.HC_TERMINAL_ID,\n    });\n    child.on("error", () => undefined);\n    child.stdin.on("error", () => undefined);\n    const encoded = JSON.stringify(payload);\n    child.stdin.end(Buffer.byteLength(encoded, "utf8") <= 65536 ? encoded : "{}");\n    child.unref();\n  } catch (error) {\n    void error;\n    return;\n  }\n}\n`;
}

function openCodePluginSource(command: string): string {
  return `${bridgeEmitterSource("opencode", command)}\nexport const MatrixSessionMetadata = async () => ({\n  event: async ({ event }) => {\n    if (event.type !== "tool.execute.after") emit(event.type, event);\n  },\n  "tool.execute.after": async (input) => emit("tool.execute.after", input),\n});\n`;
}

function piExtensionSource(command: string): string {
  return `${bridgeEmitterSource("pi", command)}\nexport default function matrixSessionMetadata(pi) {\n  function withMetadata(event, ctx) {\n    const model = ctx.model;\n    return {\n      ...event,\n      ...(model?.id ? { model: { provider: model.provider, id: model.id } } : {}),\n      strength: pi.getThinkingLevel(),\n    };\n  }\n  for (const eventName of ["before_agent_start", "agent_end", "tool_execution_end", "session_shutdown", "model_select", "thinking_level_select"]) {\n    pi.on(eventName, (event, ctx) => emit(eventName, withMetadata(event, ctx)));\n  }\n}\n`;
}
