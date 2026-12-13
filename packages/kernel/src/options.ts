import type { McpBuiltinId } from "@matrix-os/contracts/public-api/mcp";
import { ipcBuiltinGroup } from "./mcp-builtin-groups.js";
import {
  closeSync,
  fstatSync,
  openSync,
  readSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { MatrixDB } from "./db.js";
import { buildIpcTools, createIpcServer } from "./ipc-server.js";
import type { OsViewAgentTools } from "./ipc-server.js";
import { TERMINAL_AGENT_IPC_TOOL_NAMES, type TerminalAgentKernelTools } from "./tools/terminal-agents.js";
import { AGENT_ORCHESTRATION_IPC_TOOL_NAMES } from "./tools/agent-orchestration.js";
import { PROJECT_TASK_IPC_TOOL_NAMES, type ProjectTaskKernelBinding } from "./tools/project-tasks.js";
import type { OwnerAudioTranscriber } from "./tools/transcribe-audio.js";
import { DOCUMENT_APPROVAL_IPC_TOOL_NAMES, DOCUMENT_IPC_TOOL_NAMES, type DocumentKernelTools } from "./tools/documents.js";
import { getCoreAgents, loadCustomAgents, loadCustomAgentMcpAllowlists } from "./agents.js";
import { buildSystemPrompt } from "./prompt.js";
import { liveKernelMemoryPort } from "./memory-port.js";
import { ensureSdkSkillsMirror } from "./skills.js";
import {
  safetyGuardHook,
  updateStateHook,
  logActivityHook,
  createGitSnapshotHook,
  persistSessionHook,
  onSubagentComplete,
  notifyShellHook,
  preCompactHook,
  createIntegrationApprovalHook,
  createDocumentApprovalHook,
  type RequestApprovalFn,
} from "./hooks.js";
import { createProtectedFilesHook } from "./evolution.js";

const IPC_TOOL_NAMES = [
  "mcp__matrix-os-ipc__list_tasks",
  "mcp__matrix-os-ipc__create_task",
  "mcp__matrix-os-ipc__claim_task",
  "mcp__matrix-os-ipc__complete_task",
  "mcp__matrix-os-ipc__fail_task",
  "mcp__matrix-os-ipc__send_message",
  "mcp__matrix-os-ipc__read_messages",
  "mcp__matrix-os-ipc__read_state",
  "mcp__matrix-os-ipc__app_data",
  "mcp__matrix-os-ipc__load_skill",
  "mcp__matrix-os-ipc__get_persona_suggestions",
  "mcp__matrix-os-ipc__write_setup_plan",
  "mcp__matrix-os-ipc__manage_cron",
  "mcp__matrix-os-ipc__sync_files",
  "mcp__matrix-os-ipc__publish_app",
  "mcp__matrix-os-ipc__fork_app",
  "mcp__matrix-os-ipc__list_integration_inventory",
  "mcp__matrix-os-ipc__describe_service",
  "mcp__matrix-os-ipc__get_gmail_connection_options",
  "mcp__matrix-os-ipc__get_connection_attempt",
  "mcp__matrix-os-ipc__connect_service",
  "mcp__matrix-os-ipc__call_service",
  "mcp__matrix-os-ipc__list_connected_services",
  "mcp__matrix-os-ipc__sync_services",
  "mcp__matrix-os-ipc__disconnect_service",
  "mcp__matrix-os-ipc__list_custom_mcp_servers",
  "mcp__matrix-os-ipc__describe_custom_mcp_server",
  "mcp__matrix-os-ipc__call_custom_mcp_tool",
];
const OS_VIEW_IPC_TOOL_NAMES = [
  "mcp__matrix-os-ipc__list_placeable_apps",
  "mcp__matrix-os-ipc__add_app_to_desktop",
];

const BROWSER_TOOL_NAMES = [
  "mcp__matrix-os-browser__browser",
];

function parseBrowserConfig(raw: string | undefined) {
  try {
    if (!raw) return null;
    const config = JSON.parse(raw);
    if (!config.browser?.enabled) return null;
    return {
      enabled: true,
      headless: config.browser.headless ?? true,
      timeout: config.browser.timeout ?? 30000,
      idleTimeout: config.browser.idleTimeout ?? 300000,
      defaultProfile: config.browser.defaultProfile ?? "default",
    };
  } catch (error: unknown) {
    console.warn("[kernel-options] Could not decode browser config", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

async function loadBrowserConfig(homePath: string) {
  try {
    return parseBrowserConfig(await readKernelConfigBounded(join(homePath, "system", "config.json")));
  } catch (error: unknown) {
    if (!isMissingKernelConfig(error)) console.warn("[kernel-options] Could not load browser config", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

const KERNEL_EFFORT_VALUES = ["low", "medium", "high", "xhigh", "max"] as const;
const SAFE_KERNEL_MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;
const KERNEL_CONFIG_MAX_BYTES = 256 * 1024;
export type KernelEffort = (typeof KERNEL_EFFORT_VALUES)[number];
export const DEFAULT_KERNEL_MODEL = "claude-opus-5";
export const DEFAULT_KERNEL_EFFORT: KernelEffort = "high";

const ALL_ADAPTIVE_EFFORT_MODELS = new Set([
  "claude-fable-5",
  "claude-opus-5",
  "claude-sonnet-5",
]);
const FOUR_LEVEL_ADAPTIVE_EFFORT_MODELS = new Set([
  "claude-opus-4-6",
  "claude-sonnet-4-5",
]);

export function resolveKernelSdkControls(
  model: string,
  effort: string,
): { effort?: KernelEffort; thinking?: { type: "adaptive" } } {
  const normalizedEffort = KERNEL_EFFORT_VALUES.includes(effort as KernelEffort)
    ? effort as KernelEffort
    : DEFAULT_KERNEL_EFFORT;
  if (ALL_ADAPTIVE_EFFORT_MODELS.has(model)) {
    return { effort: normalizedEffort, thinking: { type: "adaptive" } };
  }
  if (FOUR_LEVEL_ADAPTIVE_EFFORT_MODELS.has(model)) {
    return {
      effort: normalizedEffort === "xhigh" ? DEFAULT_KERNEL_EFFORT : normalizedEffort,
      thinking: { type: "adaptive" },
    };
  }
  return {};
}

function parseKernelConfigFile(raw: string): { model?: string; effort?: KernelEffort } {
  const config = JSON.parse(raw);
  const kernel = config.kernel;
  if (!kernel || typeof kernel !== "object") return {};
  const model = typeof kernel.model === "string" && SAFE_KERNEL_MODEL.test(kernel.model)
    ? kernel.model
    : undefined;
  const effort = KERNEL_EFFORT_VALUES.includes(kernel.effort) ? (kernel.effort as KernelEffort) : undefined;
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
}

function isMissingKernelConfig(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT";
}

function readKernelConfigBoundedSync(path: string): string | undefined {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > KERNEL_CONFIG_MAX_BYTES) return undefined;
    const buffer = Buffer.alloc(stat.size);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf-8");
  } finally {
    closeSync(fd);
  }
}

async function readKernelConfigBounded(path: string): Promise<string | undefined> {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > KERNEL_CONFIG_MAX_BYTES) return undefined;
    const buffer = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf-8");
  } finally {
    await file.close();
  }
}

// User-tunable kernel settings persisted by the gateway settings UI under the
// `kernel` key of ~/system/config.json (Everything Is a File). Read at spawn so
// changes take effect on the next kernel turn without a code change.
export function loadKernelConfigFile(homePath: string): { model?: string; effort?: KernelEffort } {
  try {
    const configPath = join(homePath, "system", "config.json");
    const raw = readKernelConfigBoundedSync(configPath);
    return raw === undefined ? {} : parseKernelConfigFile(raw);
  } catch (err: unknown) {
    if (!isMissingKernelConfig(err)) {
      console.warn("[kernel-options] Could not load kernel config:", err instanceof Error ? err.message : String(err));
    }
    return {};
  }
}

export async function loadKernelConfigFileAsync(
  homePath: string,
): Promise<{ model?: string; effort?: KernelEffort }> {
  try {
    const raw = await readKernelConfigBounded(join(homePath, "system", "config.json"));
    return raw === undefined ? {} : parseKernelConfigFile(raw);
  } catch (err: unknown) {
    if (!isMissingKernelConfig(err)) {
      console.warn("[kernel-options] Could not load kernel config:", err instanceof Error ? err.message : String(err));
    }
    return {};
  }
}

export function resolveKernelConfigFile(homePath: string): { model: string; effort: KernelEffort } {
  const fileKernel = loadKernelConfigFile(homePath);
  return {
    model: fileKernel.model ?? DEFAULT_KERNEL_MODEL,
    effort: fileKernel.effort ?? DEFAULT_KERNEL_EFFORT,
  };
}

export async function resolveKernelConfigFileAsync(
  homePath: string,
): Promise<{ model: string; effort: KernelEffort }> {
  const fileKernel = await loadKernelConfigFileAsync(homePath);
  return {
    model: fileKernel.model ?? DEFAULT_KERNEL_MODEL,
    effort: fileKernel.effort ?? DEFAULT_KERNEL_EFFORT,
  };
}

export async function tryCreateBrowserServer(
  homePath: string,
  browserConfig: { headless: boolean; timeout: number; idleTimeout: number; defaultProfile: string },
) {
  try {
    const { createBrowserMcpServer } = await import("@matrix-os/mcp-browser/server");
    return createBrowserMcpServer({ homePath, ...browserConfig });
  } catch (err: unknown) {
    console.warn("[kernel-options] Could not create browser MCP server:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

export interface KernelConfig {
  disabledMcpBuiltins?: readonly McpBuiltinId[];
  db: MatrixDB;
  homePath: string;
  /** Internal, gateway-validated execution root for this kernel turn. */
  workingDirectory?: string;
  sessionId?: string;
  model?: string;
  effort?: string;
  maxTurns?: number;
  env?: Record<string, string | undefined>;
  requestApproval?: RequestApprovalFn;
  osViewTools?: OsViewAgentTools;
  ownerAudioTranscriber?: OwnerAudioTranscriber;
  /** Persistent terminal and coding-agent tools, provided by the gateway. */
  terminalTools?: TerminalAgentKernelTools;
  /** Document and sheet tools over the gateway document service, provided by the gateway. */
  documentTools?: DocumentKernelTools;
  /** WS-5 C4: Postgres memory for the remember/recall/forget/list_memories tools. */
  /** The project board for a run that belongs to a project; the tools stay inside that project. */
  projectTasks?: ProjectTaskKernelBinding;
  memoryPort?: import("./memory-port.js").KernelMemoryPort;
}

export async function countKernelMcpTools(config: KernelConfig): Promise<Record<McpBuiltinId, number | null>> {
  const tools = await buildIpcTools(config.db, config.homePath, config.osViewTools, config.ownerAudioTranscriber,
    config.terminalTools, config.documentTools, config.memoryPort, config.projectTasks);
  const counts = { "matrix-core": 0, "matrix-agents": 0,
    "matrix-browser": await loadBrowserConfig(config.homePath) ? 1 : null, "matrix-memory": 0 };
  for (const tool of tools) counts[ipcBuiltinGroup(tool.name)]++;
  return { ...counts, "matrix-agents": counts["matrix-agents"] || null };
}

export async function kernelOptions(config: KernelConfig) {
  const { db, homePath, sessionId } = config;

  // Mirror canonical .agents/skills/ entries into .claude/skills/ so the SDK's
  // native Skill tool can discover them via settingSources: ['project'].
  // One source of truth (.agents/skills), two discovery paths (SDK + IPC).
  ensureSdkSkillsMirror(homePath);

  // Explicit per-call config wins; otherwise fall back to the persisted
  // ~/system/config.json kernel settings, then hardcoded defaults.
  const fileKernel = resolveKernelConfigFile(homePath);
  const model = config.model ?? fileKernel.model;
  const controls = resolveKernelSdkControls(model, config.effort ?? fileKernel.effort);

  const ipcServer = await createIpcServer(
    db,
    homePath,
    config.osViewTools,
    config.ownerAudioTranscriber,
    config.terminalTools,
    config.documentTools,
    config.memoryPort,
    ...(config.projectTasks || config.disabledMcpBuiltins ? [config.projectTasks] as const : []),
    ...(config.disabledMcpBuiltins ? [config.disabledMcpBuiltins] as const : []),
  );
  const coreAgents = getCoreAgents(homePath);
  const customAgents = loadCustomAgents(`${homePath}/agents/custom`, homePath);
  const customAgentMcpAllowlists = loadCustomAgentMcpAllowlists(`${homePath}/agents/custom`);
  const agents = { ...coreAgents, ...customAgents };
  // A failed cutover check or read gives the prompt no memories; it never falls back to the legacy SQLite copy.
  const portMemories = config.memoryPort ? await liveKernelMemoryPort(config.memoryPort).then((port) => port?.list(20)).catch((error: unknown) => {
    console.warn("[kernel] Memories unavailable for the prompt:", error instanceof Error ? error.name : "UnknownError");
    return [];
  }) : undefined;
  const systemPrompt = buildSystemPrompt(homePath, db, portMemories);
  console.log("[kernel] System prompt length:", systemPrompt.length, "chars");
  console.log("[kernel] Contains app_data?", systemPrompt.includes("mcp__matrix-os-ipc__app_data"));
  const protectedFilesHook = createProtectedFilesHook(homePath);
  const gitSnapshotHook = createGitSnapshotHook(homePath);

  const mcpServers: Record<string, unknown> = { "matrix-os-ipc": ipcServer };
  const browserToolNames: string[] = [];

  const browserConfig = await loadBrowserConfig(homePath);
  if (browserConfig && !config.disabledMcpBuiltins?.includes("matrix-browser")) {
    const browserServer = await tryCreateBrowserServer(homePath, browserConfig);
    if (browserServer) {
      mcpServers["matrix-os-browser"] = browserServer;
      browserToolNames.push(...BROWSER_TOOL_NAMES);
    }
  }

  return {
    model,
    ...controls,
    systemPrompt,
    cwd: config.workingDirectory ?? homePath,
    ...(config.env ? { env: config.env } : {}),
    settingSources: ["project"] as ("user" | "project" | "local")[],
    permissionMode: "bypassPermissions" as const,
    allowDangerouslySkipPermissions: true,
    mcpServers,
    agents,
    allowedTools: [
      "Read",
      "Write",
      "Edit",
      "Bash",
      "Glob",
      "Grep",
      "Task",
      "TaskOutput",
      "WebSearch",
      "WebFetch",
      ...[
        ...IPC_TOOL_NAMES,
        ...(config.osViewTools ? OS_VIEW_IPC_TOOL_NAMES : []),
        ...(config.terminalTools ? TERMINAL_AGENT_IPC_TOOL_NAMES : []),
        ...(config.terminalTools?.orchestration ? AGENT_ORCHESTRATION_IPC_TOOL_NAMES : []),
        ...(config.documentTools ? DOCUMENT_IPC_TOOL_NAMES : []),
        ...(config.projectTasks ? PROJECT_TASK_IPC_TOOL_NAMES : []),
      ].filter(name => !config.disabledMcpBuiltins?.includes(ipcBuiltinGroup(name))),
      ...browserToolNames,
    ],
    skills: "all" as const,
    maxTurns: config.maxTurns ?? 80,
    hooks: {
      PreToolUse: [
        {
          matcher: "mcp__matrix-os-ipc__call_service|mcp__matrix-os-ipc__call_custom_mcp_tool",
          hooks: [createIntegrationApprovalHook(
            homePath,
            config.requestApproval ?? (async () => false),
            customAgentMcpAllowlists,
          ) as (...args: unknown[]) => Promise<unknown>],
        },
        ...(config.documentTools ? [{
          matcher: DOCUMENT_APPROVAL_IPC_TOOL_NAMES.join("|"),
          hooks: [createDocumentApprovalHook(
            config.requestApproval ?? (async () => false),
          ) as (...args: unknown[]) => Promise<unknown>],
        }] : []),
        {
          matcher: "Bash|Write|Edit",
          hooks: [safetyGuardHook as (...args: unknown[]) => Promise<unknown>],
        },
        {
          matcher: "Write|Edit",
          hooks: [protectedFilesHook as (...args: unknown[]) => Promise<unknown>],
        },
      ],
      PostToolUse: [
        {
          matcher: "Write|Edit",
          hooks: [updateStateHook, gitSnapshotHook, notifyShellHook].map(
            (h) => h as (...args: unknown[]) => Promise<unknown>,
          ),
        },
        {
          matcher: "Bash",
          hooks: [logActivityHook as (...args: unknown[]) => Promise<unknown>],
        },
      ],
      Stop: [
        {
          matcher: ".*",
          hooks: [persistSessionHook as (...args: unknown[]) => Promise<unknown>],
        },
      ],
      SubagentStop: [
        {
          matcher: ".*",
          hooks: [onSubagentComplete as (...args: unknown[]) => Promise<unknown>],
        },
      ],
      PreCompact: [
        {
          matcher: ".*",
          hooks: [preCompactHook as (...args: unknown[]) => Promise<unknown>],
        },
      ],
    } as Record<string, { matcher: string; hooks: ((...args: unknown[]) => Promise<unknown>)[] }[]>,
    ...(sessionId && { resume: sessionId }),
  };
}
