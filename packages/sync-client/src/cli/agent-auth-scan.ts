import { access } from "node:fs/promises";
import { join } from "node:path";
import { homedir, platform } from "node:os";

export type AgentAuthProvider =
  | "codex"
  | "claude-code"
  | "claude-code-keychain"
  | "opencode"
  | "opencode-config"
  | "pi";

export type AgentAuthAction = "adopt-local" | "device-sign-in" | "share-setup-token";

export interface AgentAuthScanEntry {
  provider: AgentAuthProvider;
  status: "found" | "missing" | "manual";
  localPath: string;
  /** Retained for older scan consumers. A discovered login stays on this computer. */
  remotePath: null;
  transferable: false;
  actions: AgentAuthAction[];
}

export interface AgentAuthScanResult {
  providers: AgentAuthScanEntry[];
}

export interface AgentAuthScanOptions {
  homeDir?: string;
  includeMacOsKeychainHint?: boolean;
}

interface LoginFile {
  provider: Extract<AgentAuthProvider, "codex" | "claude-code" | "opencode" | "pi">;
  localPath: string;
  otherComputerAction?: AgentAuthAction;
}

const LOGIN_FILES: LoginFile[] = [
  { provider: "codex", localPath: ".codex/auth.json", otherComputerAction: "device-sign-in" },
  { provider: "claude-code", localPath: ".claude/.credentials.json", otherComputerAction: "share-setup-token" },
  { provider: "opencode", localPath: ".local/share/opencode/auth.json" },
  { provider: "pi", localPath: ".pi/agent/auth.json" },
];

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (err: unknown) {
    void err;
    return false;
  }
}

function displayPath(relativePath: string): string {
  return `~/${relativePath}`;
}

export async function scanAgentAuth(options: AgentAuthScanOptions = {}): Promise<AgentAuthScanResult> {
  const homeDir = options.homeDir ?? homedir();
  const providers: AgentAuthScanEntry[] = [];

  for (const candidate of LOGIN_FILES) {
    const found = await exists(join(homeDir, candidate.localPath));
    const actions: AgentAuthAction[] = found ? ["adopt-local"] : [];
    if (candidate.otherComputerAction) actions.push(candidate.otherComputerAction);
    providers.push({
      provider: candidate.provider,
      status: found ? "found" : "missing",
      localPath: displayPath(candidate.localPath),
      remotePath: null,
      transferable: false,
      actions,
    });
  }

  const includeKeychainHint = options.includeMacOsKeychainHint ?? platform() === "darwin";
  if (includeKeychainHint) {
    providers.push({
      provider: "claude-code-keychain",
      actions: ["share-setup-token"],
      status: "manual",
      localPath: "macOS Keychain: Claude Code-credentials",
      remotePath: null,
      transferable: false,
    });
  }

  if (await exists(join(homeDir, ".config/opencode/opencode.json"))) {
    providers.push({
      provider: "opencode-config",
      actions: [],
      status: "manual",
      localPath: "~/.config/opencode/opencode.json",
      remotePath: null,
      transferable: false,
    });
  }

  return { providers };
}
