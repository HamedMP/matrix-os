import { randomBytes } from "node:crypto";
import {
  TerminalRefSchema,
  TerminalTabClientFrameSchema,
  type TerminalRef,
  type TerminalTab,
} from "@matrix-os/contracts";
import type { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import { z } from "zod/v4";
import type { AgentKind } from "./shell/agent-session-state.js";
import type { WorkspaceError } from "./project-manager.js";
import type { WorkspaceSession } from "./agent-session-manager.js";

type BridgeMode = "owner" | "observe";

/** A completed access check refused this request. A failed dependency can be retried. */
export class TerminalAttachmentRefusal extends Error {
  constructor(readonly closeCode: 4403 | 4404, message: string) {
    super(message);
    this.name = "TerminalAttachmentRefusal";
  }
}

interface SessionRuntimeBridgeOptions {
  now?: () => number;
  createAttachmentToken?: () => string;
  maxAttachments?: number;
  attachmentTtlMs?: number;
}

interface SessionAttachment {
  ownerId: string;
  terminalRef: TerminalRef;
  mode: BridgeMode;
  expiresAt: number;
}

type Failure = {
  ok: false;
  status: number;
  error: WorkspaceError;
};

const RegisterOptionsSchema = z.object({
  mode: z.enum(["owner", "observe"]),
});
const AttachmentTokenSchema = z.string().length(48).regex(/^[a-f0-9]+$/);
const ConsumeAttachmentSchema = z.object({
  attachmentToken: AttachmentTokenSchema,
  ownerId: z.string().min(1).max(256),
  terminalRef: TerminalRefSchema,
}).strict();
const DEFAULT_MAX_ATTACHMENTS = 512;
const DEFAULT_ATTACHMENT_TTL_MS = 60_000;

type ProviderLoginRuntime = Pick<TerminalRuntimeSocketClient,
  "listWorkspaces" | "ensureWorkspace" | "createTab" | "renameTab" | "terminateTab">
  & Partial<Pick<TerminalRuntimeSocketClient, "getCommandState" | "archiveEndedTab">>;

type NamedTerminal = { name: string; agent?: AgentKind };

function providerLoginRegistryError(code: "session_not_found" | "session_exists", message: string): Error {
  return Object.assign(new Error(message), { code });
}

function providerLoginCwd(cwd: string | undefined): string {
  if (!cwd || cwd === "~") return "";
  return cwd.startsWith("~/") ? cwd.slice(2) : cwd;
}

export function createProviderLoginTerminalRegistry(runtime: ProviderLoginRuntime) {
  async function find(identity: string | TerminalRef): Promise<TerminalTab> {
    const matches = (await runtime.listWorkspaces()).flatMap((workspace) => workspace.tabs
      .filter((tab) => typeof identity === "string" ? tab.name === identity
        : workspace.id === identity.workspaceId && tab.id === identity.tabId)
      .map((tab) => ({ tab, workspaceId: workspace.id })));
    if (matches.length === 0) {
      throw providerLoginRegistryError("session_not_found", "Provider terminal was not found");
    }
    if (matches.length !== 1) {
      throw new Error("Provider terminal identity is ambiguous");
    }
    const match = matches[0]!;
    if (match.tab.workspaceId !== match.workspaceId) {
      throw new Error("Provider terminal identity is invalid");
    }
    return match.tab;
  }

  async function findOptional(name: string): Promise<TerminalTab | undefined> {
    try {
      return await find(name);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "session_not_found") return undefined;
      throw error;
    }
  }

  return {
    async listProfileSessions(): Promise<NamedTerminal[]> {
      return (await runtime.listWorkspaces()).flatMap(workspace => workspace.tabs.filter(tab =>
        /^(?:provider-workflow-native-(?:codex|claude)-(?:install|uninstall)-|provider-auth-|provider-login-(?:codex|claude)-)/.test(tab.name))
        .map(tab => ({ name: tab.name, ...(tab.agent ? { agent: tab.agent.providerId as AgentKind } : {}) })));
    },
    /** Resolve only the exact server-created tab, without creating or adopting another terminal. */
    async resolveTerminalRef(identity: string): Promise<TerminalRef> {
      const [workspaceId, tabId, extra] = identity.split(":");
      const suppliedRef = TerminalRefSchema.safeParse({ workspaceId, tabId });
      const tab = await find(extra === undefined && suppliedRef.success ? suppliedRef.data : identity);
      const ref = TerminalRefSchema.safeParse({ workspaceId: tab.workspaceId, tabId: tab.id });
      if (!ref.success) throw new Error("Provider terminal identity is invalid");
      return ref.data;
    },

    async create(input: {
      name: string;
      cwd?: string;
      cmd?: string;
      agent?: AgentKind;
      exclusive?: boolean;
    }): Promise<NamedTerminal> {
      const existing = await findOptional(input.name);
      if (existing) {
        if (input.exclusive) {
          throw providerLoginRegistryError("session_exists", "Provider terminal already exists");
        }
        return { name: existing.name };
      }
      const workspace = await runtime.ensureWorkspace();
      const tab = await runtime.createTab(workspace.id, {
        name: input.name,
        cwd: providerLoginCwd(input.cwd),
        ...(input.cmd ? { command: ["sh", "-lc", input.cmd] } : {}),
        ...(input.agent ? { agent: { providerId: input.agent } } : {}),
      });
      return { name: tab.name };
    },

    async get(name: string): Promise<NamedTerminal> {
      const tab = await find(name);
      return { name: tab.name, ...(tab.agent ? { agent: tab.agent.providerId as AgentKind } : {}) };
    },

    async delete(name: string, options: { force?: boolean } = {}): Promise<void> {
      const tab = await findOptional(name);
      if (!tab) {
        if (options.force) return;
        throw providerLoginRegistryError("session_not_found", "Provider terminal was not found");
      }
      await runtime.terminateTab({ workspaceId: tab.workspaceId, tabId: tab.id });
    },

    async rename(name: string, nextName: string): Promise<NamedTerminal> {
      const tab = await find(name);
      if (name === nextName) return { name };
      if (await findOptional(nextName)) {
        throw providerLoginRegistryError("session_exists", "Provider terminal already exists");
      }
      const renamed = await runtime.renameTab(
        { workspaceId: tab.workspaceId, tabId: tab.id },
        { name: nextName, baseRevision: tab.revision },
      );
      return { name: renamed.name };
    },

    async archiveStopped(name: string, nextName: string, agent: AgentKind): Promise<NamedTerminal> {
      const tab = await find(name);
      if (!runtime.archiveEndedTab || !tab.incarnation || tab.agent?.providerId !== agent
        || (agent !== "claude" && agent !== "codex")) {
        throw new Error("Provider terminal state is unavailable");
      }
      const archived = await runtime.archiveEndedTab(
        { workspaceId: tab.workspaceId, tabId: tab.id },
        { name: nextName, expectedName: name, providerId: agent,
          expectedIncarnation: tab.incarnation, baseRevision: tab.revision },
      );
      return { name: archived.name };
    },

    async observeAgentLiveness(name: string, agent: AgentKind): Promise<"running" | "stopped" | "unknown"> {
      const tab = await find(name);
      if (tab.agent?.providerId !== agent) return "unknown";
      if (tab.status === "exited") return "stopped";
      if (["failed", "unavailable"].includes(tab.status)) return "unknown";
      if (!runtime.getCommandState) return "unknown";
      const state = await runtime.getCommandState({ workspaceId: tab.workspaceId, tabId: tab.id }, tab.incarnation);
      return state === "exited" ? "stopped" : state === "running" ? "running" : "unknown";
    },
  };
}

function failure(status: number, code: string, message: string): Failure {
  return { ok: false, status, error: { code, message } };
}

function isAttachable(session: WorkspaceSession): boolean {
  return ["starting", "running", "idle", "waiting"].includes(session.runtime.status);
}

export function terminalAttachmentAllowsFrame(
  mode: BridgeMode,
  frame: z.input<typeof TerminalTabClientFrameSchema>,
): boolean {
  if (mode === "owner") return true;
  return frame.type !== "scroll-to"
    && frame.type !== "input"
    && frame.type !== "binary"
    && !(frame.type === "resize" && frame.mode === "hard");
}

export async function resolveTerminalAttachmentMode(
  input: {
    attachmentToken?: string;
    ownerId: string;
    terminalRef: TerminalRef;
  },
  dependencies: {
    consumeSessionAttachment: (input: z.input<typeof ConsumeAttachmentSchema>) =>
      { ok: true; mode: BridgeMode } | Failure;
    requiresAttachmentToken: (ref: TerminalRef) => Promise<boolean>;
  },
): Promise<BridgeMode> {
  if (input.attachmentToken) {
    const attachment = dependencies.consumeSessionAttachment({
      attachmentToken: input.attachmentToken,
      ownerId: input.ownerId,
      terminalRef: input.terminalRef,
    });
    if (!attachment.ok) {
      if (attachment.status === 403) throw new TerminalAttachmentRefusal(4403, "Terminal attachment capability rejected");
      throw new Error("Terminal attachment capability unavailable");
    }
    return attachment.mode;
  }
  if (await dependencies.requiresAttachmentToken(input.terminalRef)) {
    throw new TerminalAttachmentRefusal(4403, "Terminal attachment capability required");
  }
  return "owner";
}

export function createSessionRuntimeBridge(options: SessionRuntimeBridgeOptions = {}) {
  const now = options.now ?? Date.now;
  const createAttachmentToken = options.createAttachmentToken
    ?? (() => randomBytes(24).toString("hex"));
  const maxAttachments = z.number().int().min(1).max(4_096)
    .parse(options.maxAttachments ?? DEFAULT_MAX_ATTACHMENTS);
  const attachmentTtlMs = z.number().int().min(1_000).max(10 * 60_000)
    .parse(options.attachmentTtlMs ?? DEFAULT_ATTACHMENT_TTL_MS);
  const attachments = new Map<string, SessionAttachment>();

  function sweepExpiredAttachments(): void {
    const currentTime = now();
    for (const [token, attachment] of attachments) {
      if (attachment.expiresAt <= currentTime) attachments.delete(token);
    }
  }

  function issueAttachment(session: WorkspaceSession, mode: BridgeMode): string {
    if (!session.terminalRef) throw new Error("Terminal reference unavailable");
    sweepExpiredAttachments();
    while (attachments.size >= maxAttachments) {
      const oldestToken = attachments.keys().next().value;
      if (oldestToken === undefined) break;
      attachments.delete(oldestToken);
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const token = AttachmentTokenSchema.parse(createAttachmentToken());
      if (attachments.has(token)) continue;
      attachments.set(token, {
        ownerId: session.ownerId,
        terminalRef: session.terminalRef,
        mode,
        expiresAt: now() + attachmentTtlMs,
      });
      return token;
    }
    throw new Error("Unable to allocate terminal attachment capability");
  }

  return {
    registerSession(
      session: WorkspaceSession,
      rawOptions: { mode: BridgeMode },
    ): { ok: true; mode: BridgeMode; terminalRef: TerminalRef; attachmentToken: string } | Failure {
      const parsed = RegisterOptionsSchema.safeParse(rawOptions);
      if (!parsed.success) {
        return failure(400, "invalid_bridge_request", "Bridge request is invalid");
      }
      if (!isAttachable(session)) {
        return failure(409, "session_unavailable", "Session is not attachable");
      }

      if (session.runtime.type === "zellij" && session.terminalRef) {
        return {
          ok: true,
          mode: parsed.data.mode,
          terminalRef: session.terminalRef,
          attachmentToken: issueAttachment(session, parsed.data.mode),
        };
      }

      return failure(400, "runtime_unsupported", "Session runtime is unsupported");
    },

    consumeSessionAttachment(
      rawInput: z.input<typeof ConsumeAttachmentSchema>,
    ): { ok: true; mode: BridgeMode } | Failure {
      const parsed = ConsumeAttachmentSchema.safeParse(rawInput);
      if (!parsed.success) {
        return failure(403, "attachment_not_authorized", "Terminal attachment is not authorized");
      }
      sweepExpiredAttachments();
      const attachment = attachments.get(parsed.data.attachmentToken);
      attachments.delete(parsed.data.attachmentToken);
      if (!attachment
        || attachment.ownerId !== parsed.data.ownerId
        || attachment.terminalRef.workspaceId !== parsed.data.terminalRef.workspaceId
        || attachment.terminalRef.tabId !== parsed.data.terminalRef.tabId) {
        return failure(403, "attachment_not_authorized", "Terminal attachment is not authorized");
      }
      return { ok: true, mode: attachment.mode };
    },

    close(): void {
      attachments.clear();
    },
  };
}
