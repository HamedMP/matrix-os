import { CODEX_VERIFIED_NPM_PACKAGE } from "../../packages/contracts/src/index.js";

export type AgentInstallId = "claude" | "codex" | "opencode" | "pi" | "antigravity";

export interface AgentInstallDefinition {
  id: AgentInstallId;
  label: string;
  binary: string;
  /** Null when upstream publishes no npm package; the curl installer is then the only install path. */
  npmPackage: string | null;
  ignoreScripts: boolean;
  docsUrl: string;
  curlInstall?: {
    docsCommand: string;
    smokeCommand: string;
  };
}

export const AGENT_INSTALLS: AgentInstallDefinition[] = [
  {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    npmPackage: "@anthropic-ai/claude-code@latest",
    ignoreScripts: false,
    docsUrl: "https://code.claude.com/docs/en/setup",
    curlInstall: {
      docsCommand: "curl -fsSL https://claude.ai/install.sh | bash",
      smokeCommand: "curl -fsSL --connect-timeout 10 --max-time 120 https://claude.ai/install.sh | bash",
    },
  },
  {
    id: "codex",
    label: "Codex",
    binary: "codex",
    npmPackage: CODEX_VERIFIED_NPM_PACKAGE,
    ignoreScripts: false,
    docsUrl: "https://github.com/openai/codex",
    curlInstall: {
      docsCommand: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
      smokeCommand: "curl -fsSL --connect-timeout 10 --max-time 120 https://chatgpt.com/codex/install.sh | sh",
    },
  },
  {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    npmPackage: "opencode-ai@latest",
    ignoreScripts: false,
    docsUrl: "https://opencode.ai/docs/",
    curlInstall: {
      docsCommand: "curl -fsSL https://opencode.ai/install | bash",
      smokeCommand: "curl -fsSL --connect-timeout 10 --max-time 120 https://opencode.ai/install | bash",
    },
  },
  {
    id: "pi",
    label: "Pi",
    binary: "pi",
    npmPackage: "@earendil-works/pi-coding-agent@1.6.0",
    ignoreScripts: true,
    docsUrl: "https://www.npmjs.com/package/@earendil-works/pi-coding-agent",
  },
  {
    id: "antigravity",
    label: "Antigravity",
    binary: "agy",
    npmPackage: null,
    ignoreScripts: false,
    docsUrl: "https://antigravity.google/cli",
    curlInstall: {
      docsCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      smokeCommand: "curl -fsSL --connect-timeout 10 --max-time 120 https://antigravity.google/cli/install.sh | bash",
    },
  },
];

export interface PackageManagerInstallDefinition {
  id: "npm" | "pnpm" | "bun" | "yarn";
  executable: string;
  commandFor(agent: AgentInstallDefinition): string;
}

function ignoreScriptsFlag(agent: AgentInstallDefinition): string {
  return agent.ignoreScripts ? "--ignore-scripts " : "";
}

function bunTrustFlag(agent: AgentInstallDefinition): string {
  return agent.ignoreScripts ? "" : "--trust ";
}

export function npmPackageOf(agent: AgentInstallDefinition): string {
  if (agent.npmPackage === null) throw new Error(`${agent.label} has no npm package`);
  return agent.npmPackage;
}

export function packageBuildName(agent: AgentInstallDefinition): string {
  return npmPackageOf(agent).replace(/@latest$/, "");
}

export const PACKAGE_MANAGER_INSTALLS: PackageManagerInstallDefinition[] = [
  {
    id: "npm",
    executable: "npm",
    commandFor: (agent) => `npm install -g ${ignoreScriptsFlag(agent)}--prefix "$MATRIX_NODE_PREFIX" ${npmPackageOf(agent)}`,
  },
  {
    id: "pnpm",
    executable: "pnpm",
    commandFor: (agent) => {
      const packageName = npmPackageOf(agent);
      const buildFlag = agent.ignoreScripts ? "" : `--allow-build=${packageBuildName(agent)} `;
      return `PNPM_HOME="$MATRIX_NODE_PREFIX/bin" pnpm add -g ${ignoreScriptsFlag(agent)}${buildFlag}${packageName}`;
    },
  },
  {
    id: "bun",
    executable: "bun",
    commandFor: (agent) => `BUN_INSTALL="$MATRIX_NODE_PREFIX/bun" bun install -g ${ignoreScriptsFlag(agent)}${bunTrustFlag(agent)}${npmPackageOf(agent)}`,
  },
  {
    id: "yarn",
    executable: "yarn",
    commandFor: (agent) => `yarn global add --prefix "$MATRIX_NODE_PREFIX/yarn" ${ignoreScriptsFlag(agent)}${npmPackageOf(agent)}`,
  },
];

export function terminalNpmInstallCommand(agent: AgentInstallDefinition): string {
  return [
    'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
    PACKAGE_MANAGER_INSTALLS[0].commandFor(agent),
  ].join("; ");
}

/** Terminal install for an agent without an npm package: the official installer URL, into the runtime prefix. */
export function terminalNativeInstallCommand(agent: AgentInstallDefinition): string {
  const url = agent.curlInstall?.docsCommand.match(/https:\/\/\S+/)?.[0];
  if (!url) throw new Error(`${agent.label} has no official installer`);
  return [
    'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
    `curl -fsSL --connect-timeout 10 --max-time 120 -o "$installer" ${url}`,
    'bash "$installer" --dir "$MATRIX_NODE_PREFIX/bin"',
  ].join("; ");
}
