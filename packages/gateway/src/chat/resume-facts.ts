import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { z } from "zod/v4";
import { appOsFailure, type AppOsCallReply, type AppOsInput, type AppOsOutput } from "@matrix-os/contracts/app-os";
import type { AppOsTerminal } from "../app-os/dispatch.js";
import { readCodingAgentThreadState } from "../coding-agents/thread-store.js";
import { registerOperationHandler, type OperationContext } from "../public-api/operation-handlers.js";
import type { RequestPrincipal } from "../request-principal.js";
import { terminalRuntimeOwnerAccess } from "../shell/workspace-routes.js";
import { ClaudeChatStateSchema } from "./claude-chat-launch.js";
import { CodingChatStateSchema } from "./coding-run-recovery.js";
import { ChatExecutionRootError, type ChatExecutionRootResolver } from "./execution-root.js";
import type { ChatResumeFactsRepository } from "./resume-facts-repository.js";

/**
 * Copy resume command (Figma L10.2): the native session behind one owned agent session, the
 * command that reopens it and the folder to run it in. Only facts the harness itself recorded
 * for that exact run count; nothing is guessed from "the newest session in a folder".
 *
 * Terminal agent rows ask WS-1's native session reader after the canonical incarnation check, and
 * answer `no_native_session` while no reader is mounted (until WS-1's producer lands).
 */

/**
 * WS-1's private read (spec ws1-ws5-terminal-resume-command): the conversation its per-launch hook
 * observed for exactly this pane incarnation. `cwd` is owner-home relative ("" is home). The producer
 * lives in the terminal launch runtime; WS-5 re-validates every field before building a command.
 */
export type TerminalNativeSessionFactsReader = (key: {
  ownerId: string;
  computerId: string;
  workspaceId: string;
  tabId: string;
  incarnation: string;
}) => Promise<{ harness: "claude" | "codex" | "opencode"; nativeSessionId: string; cwd: string } | null>;
const OPERATION = "agents.sessions.resumeCommand";
type Input = AppOsInput<typeof OPERATION>;
type Result = AppOsOutput<typeof OPERATION>;
type Harness = Extract<Result, { available: true }>["harness"];
type Unavailable = Extract<Result, { available: false }>["reason"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Per-harness id format and the CLI's own resume form (checked against each installed CLI's --help). */
const RESUME_COMMANDS: Partial<Record<Harness, { id: RegExp; argv(id: string): string[] }>> = {
  claude: { id: UUID, argv: (id) => ["claude", "--resume", id] },
  codex: { id: UUID, argv: (id) => ["codex", "resume", id] },
  opencode: { id: /^ses_[A-Za-z0-9]{8,64}$/, argv: (id) => ["opencode", "--session", id] },
  // pi: Matrix AI runs keep pi sessions in a Matrix-private agent folder that a terminal's `pi --session`
  // never reads, and the stored state does not say which folder a run used, so no command is promised.
};
const HARNESS_BY_DRIVER: Readonly<Record<string, Harness>> = { claude_code: "claude", codex: "codex", opencode: "opencode", pi: "pi" };

const TERMINAL_REF = /^terminal:(tws_[0-9a-f]{32}):(tt_[0-9a-f]{32})$/;
const CHAT_REF = /^chat:(chat_[A-Za-z0-9_-]{1,128})\/(run_[A-Za-z0-9_-]{1,128})$/;
const THREAD_ID = /^thread_[A-Za-z0-9_-]{1,128}$/;
const WORKSPACE_SESSION_ID = /^sess_[A-Za-z0-9_-]{1,128}$/;
const OpenCodeResumeStateSchema = z.object({ s: z.string().min(1).max(512), c: z.string().min(1).max(400).startsWith("/") }).strict();
const LIST_TIMEOUT_MS = 5_000;

export interface ResumeFactsDeps {
  homePath: string;
  /** The computer's owner set; only that owner reads resume facts. */
  ownerIds: readonly string[];
  chats: Pick<ChatResumeFactsRepository, "readRunSource"> | null;
  executionRoots: ChatExecutionRootResolver | null;
  terminal: AppOsTerminal | null;
  /** The coding-agent thread store's state (Codex and OpenCode native ids); the real store by default. */
  readThreads?: typeof readCodingAgentThreadState;
  /** WS-1's terminal reader; absent until its producer is mounted, so terminal refs report no session. */
  readTerminalNativeSession?: TerminalNativeSessionFactsReader;
  /** This gateway's computer id, as the terminal launch runtime keys its observations. */
  computerId?: string;
}

const OWNER_RELATIVE = (value: string) => !value.startsWith("/") && !value.includes("\0") && !value.includes("\\")
  && (value === "" || value.split("/").every((part) => part !== "" && part !== "." && part !== ".."));

class Misconfigured extends Error {
  constructor() { super("resume facts dependency unavailable"); this.name = "ResumeFactsMisconfigured"; }
}

const unavailable = (reason: Unavailable): Result => ({ available: false, reason });

/** Bare when the token is shell-safe (every validated id is), single-quoted otherwise. */
function shellQuote(token: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(token) ? token : `'${token.replaceAll("'", "'\\''")}'`;
}

function buildResumeCommand(harness: Harness, sessionId: string): string | null {
  const template = RESUME_COMMANDS[harness];
  if (!template || !template.id.test(sessionId)) return null;
  return template.argv(sessionId).map(shellQuote).join(" ");
}

function errnoOf(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String((error as NodeJS.ErrnoException).code) : undefined;
}

/** The folder as the owner sees it ("" is home), or null when it is gone or outside the home. */
async function ownerRelativeFolder(homePath: string, folder: string): Promise<string | null> {
  if (!isAbsolute(folder) || folder.includes("\0")) return null;
  try {
    const stats = await lstat(folder);
    if (!stats.isDirectory() || stats.isSymbolicLink()) return null;
    const [home, target] = await Promise.all([realpath(homePath), realpath(folder)]);
    const rel = relative(home, target);
    if (rel.startsWith("..") || isAbsolute(rel)) return null;
    return rel.split(sep).join("/");
  } catch (error: unknown) {
    const code = errnoOf(error);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") return null;
    throw error;
  }
}

export function createResumeFacts(deps: ResumeFactsDeps) {
  const readThreads = deps.readThreads ?? readCodingAgentThreadState;

  async function terminalFacts(principal: RequestPrincipal, workspaceId: string, tabId: string, incarnation: string): Promise<Result> {
    if (!deps.terminal) throw new Misconfigured();
    const workspaces = await deps.terminal.listWorkspaces({ timeoutMs: LIST_TIMEOUT_MS });
    const tab = workspaces.find((workspace) => workspace.id === workspaceId)?.tabs.find((candidate) => candidate.id === tabId);
    if (!tab) return unavailable("not_found");
    // A reused tab id with a newer incarnation never reaches the reader with the row's old one.
    if (tab.incarnation !== incarnation) return unavailable("incarnation_mismatch");
    if (!deps.readTerminalNativeSession || deps.computerId === undefined) return unavailable("no_native_session");
    const facts = await deps.readTerminalNativeSession({ ownerId: principal.userId, computerId: deps.computerId, workspaceId, tabId, incarnation });
    if (!facts) return unavailable("no_native_session");
    // Never trust the producer blindly: the harness, id format and folder are all checked again here.
    const harness = facts.harness as string;
    if (harness !== "claude" && harness !== "codex" && harness !== "opencode") return unavailable("harness_unsupported");
    const command = typeof facts.nativeSessionId === "string" ? buildResumeCommand(harness, facts.nativeSessionId) : null;
    if (!command || typeof facts.cwd !== "string" || !OWNER_RELATIVE(facts.cwd)) return unavailable("no_native_session");
    const cwd = await ownerRelativeFolder(deps.homePath, facts.cwd === "" ? deps.homePath : join(deps.homePath, facts.cwd));
    if (cwd === null) return unavailable("no_native_session");
    return { available: true, harness, sessionId: facts.nativeSessionId, command, cwd };
  }

  async function executionFolder(owner: { type: "personal"; ownerId: string }, source: { executionRoot: NonNullable<Parameters<ChatExecutionRootResolver["resolve"]>[1]>; executionRootFingerprint: string | null }) {
    if (!deps.executionRoots) throw new Misconfigured();
    try {
      const resolved = await deps.executionRoots.resolve(owner, source.executionRoot);
      // A root that now resolves elsewhere is not the folder the session ran in.
      return resolved.fingerprint === source.executionRootFingerprint ? resolved.primaryWorkspaceRoot : null;
    } catch (error: unknown) {
      if (error instanceof ChatExecutionRootError && error.code !== "validation_unavailable") return null;
      throw error;
    }
  }

  async function chatFacts(principal: RequestPrincipal, chatId: string, runId: string): Promise<Result> {
    if (!deps.chats) throw new Misconfigured();
    const owner = { type: "personal" as const, ownerId: principal.userId };
    const source = await deps.chats.readRunSource(owner, { chatId, runId });
    if (!source) return unavailable("not_found");
    const harness = HARNESS_BY_DRIVER[source.driverKind];
    if (!harness || !RESUME_COMMANDS[harness]) return unavailable("harness_unsupported");
    const state = source.adapterState;
    // Rewound or forked runs invalidate their session: the native transcript no longer matches the Chat.
    if (!state || state.invalidated || state.schemaVersion !== 1) return unavailable("no_native_session");
    const runFolder = () => source.executionRoot
      ? executionFolder(owner, { executionRoot: source.executionRoot, executionRootFingerprint: source.executionRootFingerprint })
      : Promise.resolve<string | null>(null);

    let native: { sessionId: string; folder: string | null } | null = null;
    if (harness === "claude") {
      const parsed = ClaudeChatStateSchema.safeParse(state.state);
      // A protected session never wrote its newer turns to the native transcript.
      if (parsed.success && !parsed.data.canonicalHistoryRequired) {
        native = { sessionId: parsed.data.sessionId, folder: source.executionRoot ? await runFolder() : deps.homePath };
      }
    } else {
      const parsed = CodingChatStateSchema.safeParse(state.state);
      const threadId = parsed.success ? parsed.data.conversationId : "";
      if (THREAD_ID.test(threadId)) {
        const thread = (await readThreads(deps.homePath)).threads
          .find((candidate) => candidate.ownerId === principal.userId && candidate.id === threadId && candidate.providerId === harness);
        const resume = thread?.providerResumeState;
        if (harness === "codex" && resume?.providerThreadId) {
          const rootChat = WORKSPACE_SESSION_ID.test(resume.conversationId)
            ? join(deps.homePath, "temporary", "root-chat-workspaces", resume.conversationId) : null;
          native = { sessionId: resume.providerThreadId, folder: source.executionRoot ? await runFolder() : rootChat };
        } else if (harness === "opencode" && resume) {
          let packed: unknown = null;
          try { packed = JSON.parse(resume.conversationId); } catch (error: unknown) {
            if (!(error instanceof SyntaxError)) throw error;
          }
          const opencode = OpenCodeResumeStateSchema.safeParse(packed);
          if (opencode.success) native = { sessionId: opencode.data.s, folder: opencode.data.c };
        }
      }
    }
    if (!native?.folder) return unavailable("no_native_session");
    const command = buildResumeCommand(harness, native.sessionId);
    if (!command) return unavailable("no_native_session");
    const cwd = await ownerRelativeFolder(deps.homePath, native.folder);
    if (cwd === null) return unavailable("no_native_session");
    return { available: true, harness, sessionId: native.sessionId, command, cwd };
  }

  return async function resumeFacts(principal: RequestPrincipal, input: Input, context: Pick<OperationContext, "isEnabled" | "caller">): Promise<AppOsCallReply> {
    if (!(await context.isEnabled("studio_v2_agents"))) return appOsFailure("unavailable");
    // Apps and views never read native session ids; collaborators are not the computer's owner.
    if (context.caller.kind !== "owner") return appOsFailure("denied");
    const access = terminalRuntimeOwnerAccess(principal, deps.ownerIds);
    if (access === "unavailable") return appOsFailure("unavailable");
    if (access !== "allowed") return appOsFailure("denied");
    try {
      const terminal = TERMINAL_REF.exec(input.sessionRef);
      if (terminal) {
        if (!input.incarnation) return appOsFailure("invalid_request");
        return { ok: true, result: await terminalFacts(principal, terminal[1]!, terminal[2]!, input.incarnation) };
      }
      const chat = CHAT_REF.exec(input.sessionRef);
      if (!chat || input.incarnation !== undefined) return appOsFailure("invalid_request");
      return { ok: true, result: await chatFacts(principal, chat[1]!, chat[2]!) };
    } catch (error: unknown) {
      console.warn("[chat/resume-facts] lookup failed:", error instanceof Error ? error.name : "UnknownError");
      return appOsFailure("unavailable");
    }
  };
}

/** Serves `agents.sessions.resumeCommand`; call after the public API binds (unbinding clears handlers). */
export function registerResumeFactsOperation(deps: ResumeFactsDeps): () => void {
  const resumeFacts = createResumeFacts(deps);
  return registerOperationHandler(OPERATION, (principal, input, context) => resumeFacts(principal, input, context));
}
