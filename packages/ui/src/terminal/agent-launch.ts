import { CODEX_TERMINAL_LAUNCH_COMMAND, CODEX_VERIFIED_NPM_PACKAGE } from "@matrix-os/contracts";

export type TerminalAgentId = "claude" | "codex" | "hermes" | "opencode" | "pi" | "antigravity";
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
  /** Upstream's documented installer, for agents without an npm package. */
  officialInstaller?: { url: string };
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
  {
    id: "antigravity",
    label: "Antigravity",
    shortLabel: "Antigravity",
    color: "#FFFFFF",
    logoSrc: "/agent-logos/antigravity.svg",
    launchCommand: "agy",
    installPackage: null,
    officialInstaller: { url: "https://antigravity.google/cli/install.sh" },
  },
];

export function isTerminalAgentId(value: unknown): value is TerminalAgentId {
  return TERMINAL_AGENT_OPTIONS.some((option) => option.id === value);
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

export function terminalAgentCanInstall(option: TerminalAgentOption): boolean {
  return option.installPackage !== null || option.officialInstaller !== undefined;
}

export function terminalAgentInstallCommand(option: TerminalAgentOption): string {
  const prefix = [
    'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
    'export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"',
  ];
  if (option.installPackage) {
    const flags = option.installFlags?.join(" ") ?? "";
    const extraFlags = flags ? `${flags} ` : "";
    return [...prefix, `npm install -g ${extraFlags}--prefix "$MATRIX_NODE_PREFIX" ${option.installPackage}`].join("; ");
  }
  if (option.officialInstaller) {
    // Same managed prefix as provisioning, so Terminal and VPS installs find one executable.
    // Download, then run: `curl | bash` in sh reports success when the download fails.
    return [...prefix, officialInstallerCommand(option.officialInstaller.url)].join("; ");
  }
  throw new Error("Native installation is unavailable from Terminal");
}

/** POSIX sh: fails when the download or the installer fails, and always removes the script. */
export function officialInstallerCommand(url: string): string {
  return `installer="$(mktemp)" && { curl -fsSL --connect-timeout 10 --max-time 120 -o "$installer" ${url} `
    + `&& bash "$installer" --dir "$MATRIX_NODE_PREFIX/bin"; status=$?; rm -f "$installer"; [ "$status" -eq 0 ]; }`;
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
