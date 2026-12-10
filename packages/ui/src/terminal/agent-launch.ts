import { z } from "zod/v4";
import { CODEX_TERMINAL_LAUNCH_COMMAND, CODEX_VERIFIED_NPM_PACKAGE, TerminalTabIdSchema, TerminalWorkspaceIdSchema } from "@matrix-os/contracts";
import type { ComputerBinding, ComputerRequestInit } from "../computers/computer-binding.js";

export type TerminalAgentId = "claude" | "codex" | "hermes" | "opencode" | "pi";
export type TerminalAgentInstallState = "installed" | "missing" | "unknown";
export type TerminalAgentMenuAction = "launch" | "install";

export interface TerminalAgentOption {
  id: TerminalAgentId;
  label: string;
  shortLabel: string;
  color: string;
  logoSrc: string;
  shortcut?: string;
  launchCommand: string;
  installPackage: string | null;
  installFlags?: string[];
  claudeMode?: boolean;
}

export interface TerminalAgentStatus {
  id: TerminalAgentId;
  installState: TerminalAgentInstallState;
}

export const TERMINAL_AGENT_OPTIONS: TerminalAgentOption[] = [
  {
    id: "claude",
    label: "Claude Code",
    shortLabel: "Claude",
    launchCommand: "claude",
    color: "#D8792C",
    logoSrc: "/agent-logos/claude-code.png",
    shortcut: "⌘⇧C",
    installPackage: "@anthropic-ai/claude-code@latest",
    claudeMode: true,
  },
  {
    id: "codex",
    label: "Codex",
    shortLabel: "Codex",
    color: "#465243",
    logoSrc: "/agent-logos/codex.png",
    shortcut: "⌘⇧X",
    launchCommand: CODEX_TERMINAL_LAUNCH_COMMAND,
    installPackage: CODEX_VERIFIED_NPM_PACKAGE,
  },
  {
    id: "hermes", label: "Hermes", shortLabel: "Hermes", color: "#465243",
    logoSrc: "/agent-logos/hermes-agent.png", launchCommand: "hermes", installPackage: null,
  },
  {
    id: "opencode",
    label: "OpenCode",
    shortLabel: "OpenCode",
    color: "#111111",
    logoSrc: "/agent-logos/opencode-white.png",
    launchCommand: "opencode",
    installPackage: "opencode-ai@latest",
  },
  {
    id: "pi",
    label: "Pi",
    shortLabel: "Pi",
    color: "#1E2F5C",
    logoSrc: "/agent-logos/pi-coding-agent.png",
    launchCommand: "pi",
    installPackage: "@earendil-works/pi-coding-agent@1.6.0",
    installFlags: ["--ignore-scripts"],
  },
];

export function isTerminalAgentId(value: unknown): value is TerminalAgentId {
  return value === "hermes" || value === "claude" || value === "codex" || value === "opencode" || value === "pi";
}

function isTerminalAgentInstallState(value: unknown): value is TerminalAgentInstallState {
  return value === "installed" || value === "missing" || value === "unknown";
}

export function parseTerminalAgentStatuses(value: unknown): TerminalAgentStatus[] {
  if (!value || typeof value !== "object" || !("agents" in value) || !Array.isArray(value.agents)) {
    return [];
  }
  const statuses: TerminalAgentStatus[] = [];
  for (const candidate of value.agents) {
    if (!candidate || typeof candidate !== "object") continue;
    const agent = candidate as { id?: unknown; installState?: unknown; installed?: unknown };
    if (!isTerminalAgentId(agent.id)) continue;
    if (isTerminalAgentInstallState(agent.installState)) {
      statuses.push({ id: agent.id, installState: agent.installState });
    } else if (agent.installed === true) {
      statuses.push({ id: agent.id, installState: "installed" });
    } else if (agent.installed === false) {
      statuses.push({ id: agent.id, installState: "missing" });
    } else if (agent.installed === null) {
      statuses.push({ id: agent.id, installState: "unknown" });
    }
  }
  return statuses;
}

export function resolveTerminalAgentMenuState(
  installState: TerminalAgentInstallState,
  checking: boolean,
  statusUnavailable: boolean,
  canInstall = true,
): { action: TerminalAgentMenuAction; statusLabel: "Install" | "Checking…" | "Status unavailable" | "Not installed" | null } {
  if (installState === "missing") return canInstall ? { action: "install", statusLabel: "Install" } : { action: "launch", statusLabel: "Not installed" };
  if (installState === "unknown" && checking) return { action: "launch", statusLabel: "Checking…" };
  if (installState === "unknown" && statusUnavailable) {
    return { action: "launch", statusLabel: "Status unavailable" };
  }
  if (installState === "unknown") return { action: "launch", statusLabel: "Status unavailable" };
  return { action: "launch", statusLabel: null };
}

export function terminalAgentInstallCommand(option: TerminalAgentOption): string {
  if (!option.installPackage) throw new Error("Native installation is unavailable from Terminal");
  const flags = option.installFlags?.join(" ") ?? "";
  const extraFlags = flags ? `${flags} ` : "";
  return [
    'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
    'export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"',
    `npm install -g ${extraFlags}--prefix "$MATRIX_NODE_PREFIX" ${option.installPackage}`,
  ].join("; ");
}

export function terminalAgentVisibleInstallCommand(option: TerminalAgentOption): string {
  const command = terminalAgentInstallCommand(option);
  return `sh -lc ${shellQuote(`printf '%s\\n' ${shellQuote(command)}; ${command}`)}`;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Shared explicit-selection producer. An agent display hint or arbitrary command never opts into admission. */
export function terminalAgentCreateOptions(option: TerminalAgentOption, action: TerminalAgentMenuAction) {
  return action === "launch" ? { agent: option.id, managedAgent: option.id,
    ...(option.id === "codex" ? { compatMode: "codex-tui" as const } : {}) } : { cmd: terminalAgentVisibleInstallCommand(option) };
}
export function terminalTabLaunchFields(options: { cmd?: string; agent?: TerminalAgentId; managedAgent?: TerminalAgentId }) {
  if (options.managedAgent) return { managedLaunch: { harness: options.managedAgent } };
  return { ...(options.cmd ? { command: ["sh", "-lc", options.cmd] } : {}),
    ...(options.agent ? { agent: { providerId: options.agent } } : {}) };
}

const EnsuredWorkspace = z.object({ workspace: z.object({ id: TerminalWorkspaceIdSchema }) });
const CreatedTab = z.object({ tab: z.object({ id: TerminalTabIdSchema }) });
const CHOOSER_TIMEOUT_MS = 10_000;

/** Both chooser actions use the exact same authenticated computer binding. */
export function bindTerminalChooser(computerId: string, binding: ComputerBinding) {
  if (computerId !== binding.computerId || binding.signal.aborted) return null;

  async function json(path: string, init?: ComputerRequestInit): Promise<unknown> {
    binding.signal.throwIfAborted();
    init?.signal?.throwIfAborted();
    const response = await binding.request(path, { ...init, timeoutMs: CHOOSER_TIMEOUT_MS });
    if (!response.ok) throw new Error("Terminal computer unavailable");
    const body: unknown = await response.json();
    binding.signal.throwIfAborted();
    init?.signal?.throwIfAborted();
    return body;
  }

  return {
    async inventory(signal?: AbortSignal): Promise<TerminalAgentStatus[]> {
      return parseTerminalAgentStatuses(await json("/api/agents", { signal }));
    },
    async create(agent: TerminalAgentId | "shell", signal?: AbortSignal) {
      const option = TERMINAL_AGENT_OPTIONS.find(({ id }) => id === agent);
      if (agent !== "shell" && !option) throw new Error("Terminal agent unavailable");
      const { workspace } = EnsuredWorkspace.parse(await json("/api/terminal/workspaces/ensure", { method: "POST", body: {}, signal }));
      const launch = option ? terminalTabLaunchFields(terminalAgentCreateOptions(option, "launch")) : {};
      const { tab } = CreatedTab.parse(await json(`/api/terminal/workspaces/${workspace.id}/tabs`, {
        method: "POST", body: { name: option?.shortLabel ?? "Terminal", cwd: "", ...launch }, signal,
      }));
      return { computerId, runtimeSlot: binding.target.runtimeSlot, workspaceId: workspace.id, tabId: tab.id };
    },
  };
}
