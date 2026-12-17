import { join } from "node:path";
import { z } from "zod/v4";
import type { FocusedPaneRuntimeObservation } from "./focused-pane-runtime.js";
import {
  AgentKindSchema,
  type AgentKind,
  type AgentSessionSnapshot,
} from "./agent-session-state.js";
import { SESSION_NAME_PATTERN } from "./names.js";
import type { ScrollbackStore } from "./scrollback-store.js";
import type { TerminalGitContext, TerminalGitContextInput } from "./terminal-git-context.js";

const ShellPlacementSchema = z.enum(["active", "background"]);
const ShellVisualStatusSchema = z.enum(["running", "finished", "idle", "waiting"]);
const ShellSessionReferenceSourceSchema = z.enum(["pane", "workspace", "legacy"]);
const SharedControlModeSchema = z.enum(["eligible", "shared"]);
const ShellSessionReferenceSchema = z.object({
  id: z.string().min(1).max(128),
  source: ShellSessionReferenceSourceSchema,
  sessionName: z.string().regex(SESSION_NAME_PATTERN),
});

export interface ShellRegistryAdapter {
  listSessions(): Promise<string[]>;
  getSessionCreatedAt?(name: string): Promise<string | null>;
  focusedPaneRuntime?(name: string): Promise<FocusedPaneRuntimeObservation>;
  createSession(options: {
    name: string;
    cwd?: string;
    layout?: string;
    cmd?: string;
    collaboration?: { executionGeneration: number };
  }): Promise<void>;
  recoverSession?(options: { name: string; cwd?: string }): Promise<void>;
  deleteSession(name: string, options?: { force?: boolean }): Promise<void>;
  renameSession?(name: string, nextName: string): Promise<void>;
}

const ShellSessionSchema = z.object({
  name: z.string(),
  status: z.enum(["active", "exited"]),
  createdAt: z.string(),
  updatedAt: z.string(),
  layoutName: z.string().optional(),
  tabs: z.array(z.object({
    idx: z.number(),
    name: z.string().optional(),
    focused: z.boolean().optional(),
    createdAt: z.string().optional(),
  })).default([]),
  attachedClients: z.number().int().nonnegative().default(0),
  lastSeq: z.number().int().nonnegative().optional(),
  placement: ShellPlacementSchema.default("active"),
  lastSeenSeq: z.number().int().nonnegative().nullable().default(null),
  // "session" for sessions created after reaper support shipped; absent for
  // pre-upgrade sessions, which are exempt from TTL reaping (spec 107 FR-018).
  kind: z.string().optional(),
  // Canonical terminal size negotiated across hard clients (spec 107 FR-006).
  canonicalSize: z.object({
    cols: z.number().int().min(1).max(500),
    rows: z.number().int().min(1).max(200),
  }).optional(),
  visualStatus: ShellVisualStatusSchema.optional(),
  visualStatusUpdatedAt: z.string().optional(),
  agent: AgentKindSchema.optional(),
  cwd: z.string().max(4096).optional(),
  pinned: z.boolean().optional(),
  creatorActorId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
  collaborationScopeId: z.uuid().optional(),
  sessionIncarnation: z.string().regex(/^terminal-[a-f0-9]{32}$/).optional(),
  executionGeneration: z.number().int().positive().optional(),
  sharedControlMode: SharedControlModeSchema.optional(),
  contributorControl: z.boolean().optional(),
});


type PersistedShellSession = z.infer<typeof ShellSessionSchema>;
type ShellSessionReference = z.infer<typeof ShellSessionReferenceSchema>;
export type ShellPlacement = z.infer<typeof ShellPlacementSchema>;
export type ShellVisualStatus = z.infer<typeof ShellVisualStatusSchema>;
export type ShellAgentLiveness = "running" | "stopped" | "unknown";
export type ShellSessionAliasSource = z.infer<typeof ShellSessionReferenceSourceSchema>;
export interface ShellSessionAlias {
  name: string;
  target: string;
  source: ShellSessionAliasSource;
}
export type ShellSession = Omit<PersistedShellSession, "cwd"> & {
  /** Home-relative active pane path; absolute host paths are never exposed. */
  cwd?: string;
  canonicalName: string;
  latestSeq: number | null;
  unread: boolean;
  visualStatus: ShellVisualStatus;
  attachCommand: string;
  aliases: ShellSessionAlias[];
  references: ShellSessionReference[];
  recoverable: boolean;
  incarnationVerified: boolean;
  recoveryReason?: "missing_runtime_session";
  /** Agent currently observed in the focused pane, not the persisted launch provider. */
  agent?: AgentKind;
  subtitle?: string;
  lastAction?: string;
  agentUpdatedAt?: string;
  model?: string;
  strength?: string;
  project?: string;
  repository?: string;
  branch?: string;
  pullRequest?: TerminalGitContext["pullRequest"];
};

export interface ShellSessionUiStatePatch {
  placement?: ShellPlacement;
  lastSeenSeq?: number | null;
  pinned?: boolean;
  /** @deprecated Accepted for one compatibility release and intentionally ignored. */
  visualStatus?: ShellVisualStatus;
}

export interface ShellNameScopedStore {
  rename(fromName: string, toName: string): Promise<void>;
}

export interface ShellAgentStateStore extends ShellNameScopedStore {
  get(name: string): Promise<AgentSessionSnapshot | null>;
  delete(name: string): Promise<void>;
}

export interface ShellRegistryOptions {
  homePath: string;
  adapter: ShellRegistryAdapter;
  persistPath?: string;
  scrollbackStore?: ScrollbackStore;
  preferencesStore?: ShellNameScopedStore;
  agentStateStore?: ShellAgentStateStore;
  gitContextResolver?: { resolve(input: TerminalGitContextInput): Promise<TerminalGitContext | null> };
}

export function inferAgentFromCommand(command: string | undefined): AgentKind | undefined {
  if (!command) return undefined;
  const tokens = command.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((token) => (
    token.replace(/^(?:"(.*)"|'(.*)')$/, "$1$2")
  )) ?? [];
  let index = 0;
  if (tokens[index]?.split("/").pop() === "env") {
    index += 1;
    while (index < tokens.length) {
      const token = tokens[index];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
        index += 1;
        continue;
      }
      if (token === "--") {
        index += 1;
        break;
      }
      if (token === "-i" || token === "--ignore-environment" || token === "-0" || token === "--null") {
        index += 1;
        continue;
      }
      if (/^(?:--unset|--chdir)=/.test(token) || /^-[uC].+/.test(token)) {
        index += 1;
        continue;
      }
      if (token === "-u" || token === "--unset" || token === "-C" || token === "--chdir") {
        if (tokens[index + 1] === undefined) return undefined;
        index += 2;
        continue;
      }
      if (token.startsWith("-")) return undefined;
      break;
    }
  }
  const executable = tokens[index]?.split("/").pop();
  const parsed = AgentKindSchema.safeParse(executable);
  if (parsed.success) return parsed.data;

  const wrappedScript = tokens[index + 1];
  const matrixNodePrefix = process.env.MATRIX_NODE_PREFIX?.trim() || "/opt/matrix/runtime/node";
  const managedCodexLaunchers = [
    join(matrixNodePrefix, "bin", "codex"),
    join(matrixNodePrefix, "lib", "node_modules", "@openai", "codex", "bin", "codex.js"),
  ];
  if (
    executable === "node"
    && wrappedScript !== undefined
    && managedCodexLaunchers.includes(wrappedScript)
  ) {
    return "codex";
  }
  return undefined;
}
