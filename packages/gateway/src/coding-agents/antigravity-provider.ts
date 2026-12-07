import { z } from "zod/v4";
import {
  AgentProviderSummarySchema,
  AgentThreadEventSchema,
  type AgentAttachment,
  type AgentThreadEvent,
  type SafeClientError,
} from "@matrix-os/contracts";
import { createProjectManager } from "../project-manager.js";
import { createWorktreeManager } from "../worktree-manager.js";
import { safeDisplayPath } from "../chat/safe-activity-projection.js";
import { resolveTerminalNativeExecutable, terminalNativeSearchDirectories } from "../terminal/native-launch.js";
import type { AntigravityCliProbe } from "./antigravity-cli.js";
import {
  AntigravityAcpError,
  AntigravitySessionIdSchema,
  createAntigravityAcpClient,
  denyAntigravityPermissions,
} from "./antigravity-acp.js";
import { antigravityTokenUsage, createAntigravityAcpNormalizer } from "./antigravity-acp-events.js";
import { createAntigravityApprovalBroker } from "./antigravity-approvals.js";
import {
  prepareAntigravitySandbox,
  resolveAntigravityBubblewrap,
  type AntigravitySandboxPreparation,
} from "./antigravity-sandbox.js";
import { codingPreviewOmissionNotice, createCodingPreviewPublisher } from "./coding-preview-publisher.js";
import { logCodingAgentWarning } from "./diagnostics.js";
import type { CodingAgentProviderAdapter, CodingAgentProviderEventPublisher } from "./provider-adapter.js";
import { spawnIsolatedProviderProcess } from "./provider-process-isolation.js";

/**
 * Antigravity Chat turns run `agy acp` (Agent Client Protocol over stdio)
 * inside bubblewrap with the workspace read-only, using the owner's own Google
 * sign-in and no Matrix credentials. ACP permission requests become canonical
 * Chat approvals answered once; approved commands still run inside the
 * sandbox. agy's file edits never ask, so the read-only mount is the
 * enforcing control.
 *
 * Lifecycle: one confined process per turn. Follow-up turns `session/resume`
 * the saved ACP session (agy 1.5.25 keeps context and replays nothing), so no
 * idle process is held between turns. Active turns are capped; abort, timeouts
 * and eviction cancel the session, close stdin, then SIGTERM and SIGKILL.
 * `--die-with-parent` ends the sandbox if the gateway itself exits.
 */
const INIT_TIMEOUT_MS = 30_000;
const TURN_TIMEOUT_MS = 60 * 60_000;
const DEFAULT_KILL_GRACE_MS = 2_000;
const PROBE_MAX_AGE_MS = 30_000;
const MAX_ACTIVE_PROCESSES = 100;
const MAX_EVENTS = 480;
const MAX_STDERR_CHARS = 8 * 1024;
const MAX_PROMPT_BYTES = 96 * 1024;
const MAX_SESSION_MODELS = 128;

const ResumeStateSchema = z.object({
  v: z.literal(1),
  c: AntigravitySessionIdSchema,
  d: z.string().min(1).max(400).startsWith("/")
    .refine(path => !/[\0\r\n]/.test(path) && !path.split("/").some(part => part === "." || part === "..")),
}).strict();
const InitializeResultSchema = z.looseObject({
  protocolVersion: z.literal(1),
  agentCapabilities: z.looseObject({
    sessionCapabilities: z.looseObject({ resume: z.unknown().optional() }).optional(),
  }).optional(),
});
const SessionResultSchema = z.looseObject({
  sessionId: AntigravitySessionIdSchema.optional(),
  models: z.looseObject({
    availableModels: z.array(z.looseObject({ modelId: z.string().min(1).max(128) })).max(MAX_SESSION_MODELS),
  }).optional(),
});
const PromptResultSchema = z.looseObject({
  stopReason: z.enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]),
  usage: z.unknown().optional(),
});
type PromptResult = z.infer<typeof PromptResultSchema>;

type Safe = Pick<SafeClientError, "code" | "safeMessage" | "retryable"> & { recoveryActions: SafeClientError["recoveryActions"] };
const safe = (code: string, safeMessage: string, retryable: boolean, recoveryActions: Safe["recoveryActions"] = retryable ? ["retry"] : []): Safe =>
  ({ code, safeMessage, retryable, recoveryActions });
const ERRORS = {
  sandbox: safe("sandbox_unavailable", "Antigravity can only run in read-only mode on this computer.", false),
  confinement: safe("sandbox_unavailable", "Antigravity needs the Matrix sandbox, which is unavailable on this computer.", false),
  project: safe("project_required", "Open a project to use Antigravity in Chat.", false),
  signedOut: safe("agent_authentication_required", "Sign in to Antigravity in Agents & providers.", false, ["sign_in"]),
  missing: safe("agent_agent_unavailable", "Antigravity is not installed on this computer.", false, ["open_setup_terminal"]),
  unavailable: safe("agent_service_failed", "Antigravity is unavailable right now. Try again.", true),
  model: safe("agent_model_unavailable", "That Antigravity model is unavailable. Choose another model.", false),
  request: safe("agent_invalid_request", "This message cannot be sent to Antigravity.", false),
  session: safe("agent_session_unavailable", "This Antigravity conversation cannot be continued. Start a new chat.", false, ["start_new_session"]),
  refused: safe("agent_request_refused", "Antigravity declined this request.", false),
  initTimeout: safe("agent_request_timeout", "Antigravity did not start in time. Try again.", true),
  turnTimeout: safe("agent_execution_timeout", "Antigravity took too long and was stopped.", false),
  protocol: safe("agent_invalid_response", "Antigravity returned an unexpected response. Try again.", true),
  failed: safe("agent_service_failed", "Antigravity could not finish this turn. Try again.", true),
} as const;

/** A Matrix-authored failure raised while driving the ACP session. */
class TurnFailure extends Error {
  constructor(readonly safeError: Safe) { super(safeError.code); }
}

export interface AntigravityProcess {
  stdin: { write(chunk: string): boolean; end(): void; on(event: "error", listener: (error: Error) => void): unknown };
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): void; once(event: "end" | "close", listener: () => void): void };
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): void };
  once(event: "exit", listener: (code: number | null) => void): void;
  once(event: "error", listener: (error: Error) => void): void;
  kill(signal: NodeJS.Signals): void;
}
export type AntigravitySpawnFn = (command: string, args: string[], options: { cwd: string; env: Record<string, string> }) => AntigravityProcess;
export type AntigravitySandboxPreparer = (input: { homePath: string; workspace: string; executable: string }) => Promise<AntigravitySandboxPreparation>;

export interface AntigravityCodingAgentProviderOptions {
  homePath: string;
  probe: AntigravityCliProbe;
  resolveExecutable?: () => Promise<string | undefined>;
  resolveBubblewrap?: () => Promise<string | undefined>;
  prepareSandbox?: AntigravitySandboxPreparer;
  spawnFn?: AntigravitySpawnFn;
  resolveProjectPath?: (projectSlug: string) => Promise<string | null>;
  resolveWorktreePath?: (projectSlug: string, worktreeId: string) => Promise<string | null>;
  /** Test seams; production uses the 30-second init and 60-minute turn bounds. */
  initTimeoutMs?: number;
  turnTimeoutMs?: number;
  killGraceMs?: number;
  /** Test seam; capped at the supervised approval timeout. */
  approvalTimeoutMs?: number;
}

const defaultSpawn: AntigravitySpawnFn = (command, args, options) =>
  spawnIsolatedProviderProcess(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] });

function boundedClamp(value: number | undefined, fallback: number): number {
  return Math.max(1, Math.min(Math.floor(value ?? fallback), fallback));
}

function promptFor(message: string, attachments: AgentAttachment[] | undefined, options: { homePath: string; executionRoot: string }): string | null {
  const references = (attachments ?? [])
    .filter(attachment => attachment.kind === "file" || attachment.kind === "structured_ref")
    .map(attachment => {
      const path = safeDisplayPath(attachment.path, options);
      return `- ${attachment.label}${path ? `: ${path}` : ""}`;
    });
  const prompt = references.length > 0 ? `${message}\n\nContext references:\n${references.join("\n")}` : message;
  if (prompt.includes("\0") || Buffer.byteLength(prompt, "utf8") > MAX_PROMPT_BYTES) return null;
  // A leading space keeps agy from running the prompt as one of its slash commands.
  return prompt.startsWith("/") ? ` ${prompt}` : prompt;
}

function eventBase(threadId: string, now: () => Date, nextEventId: () => string) {
  return { eventId: nextEventId(), threadId, occurredAt: now().toISOString() };
}
function errorEvent(threadId: string, error: Safe, now: () => Date, nextEventId: () => string): AgentThreadEvent {
  return AgentThreadEventSchema.parse({ ...eventBase(threadId, now, nextEventId), type: "thread.error", error });
}
function lifecycleEvents(threadId: string, outcome: "completed" | "failed" | "aborted", now: () => Date, nextEventId: () => string): AgentThreadEvent[] {
  return [
    ...(outcome === "failed" ? [] : [AgentThreadEventSchema.parse({ ...eventBase(threadId, now, nextEventId), type: "thread.status", status: outcome })]),
    AgentThreadEventSchema.parse({ ...eventBase(threadId, now, nextEventId), type: "thread.completed", outcome }),
  ];
}

type Phase = "initialize" | "session" | "model" | "prompt";
function failureFor(error: unknown, phase: Phase): Safe {
  if (error instanceof TurnFailure) return error.safeError;
  if (error instanceof AntigravityAcpError) {
    if (error.kind === "timeout") return phase === "initialize" ? ERRORS.initTimeout : phase === "prompt" ? ERRORS.turnTimeout : ERRORS.failed;
    if (error.kind === "protocol") return ERRORS.protocol;
    if (error.kind === "remote" && phase === "model") return ERRORS.model;
    return ERRORS.failed;
  }
  logCodingAgentWarning("Antigravity turn failed unexpectedly", error);
  return ERRORS.failed;
}

interface TurnInput {
  threadId: string; scope: string; message: string; attachments?: AgentAttachment[]; model?: string;
  sandboxMode?: string; cwd: string; resumeSessionId?: string; signal?: AbortSignal;
  now: () => Date; nextEventId: () => string; publishEvents?: CodingAgentProviderEventPublisher;
}
interface TurnResult {
  events: AgentThreadEvent[]; outcome: "completed" | "failed" | "aborted"; error?: Safe;
  sessionId?: string; previewTruncated?: boolean;
}
interface Admission { bubblewrap: string; args: string[]; workspace: string; modelId: string; prompt: string }

export function createAntigravityCodingAgentProvider(options: AntigravityCodingAgentProviderOptions): CodingAgentProviderAdapter {
  const { directories } = terminalNativeSearchDirectories({ homePath: options.homePath });
  // bubblewrap's own environment; agy's is rebuilt from scratch inside (`--clearenv`).
  const env = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" };
  const resolveExecutable = options.resolveExecutable ?? (() => resolveTerminalNativeExecutable("antigravity", directories));
  const resolveBubblewrap = options.resolveBubblewrap ?? (() => resolveAntigravityBubblewrap());
  const prepareSandbox = options.prepareSandbox ?? (input => prepareAntigravitySandbox(input));
  const spawnFn = options.spawnFn ?? defaultSpawn;
  const initTimeoutMs = boundedClamp(options.initTimeoutMs, INIT_TIMEOUT_MS);
  const turnTimeoutMs = boundedClamp(options.turnTimeoutMs, TURN_TIMEOUT_MS);
  const killGraceMs = boundedClamp(options.killGraceMs ?? DEFAULT_KILL_GRACE_MS, 10_000);
  const active = new Map<string, { abort(): void; evict(): void }>();
  const approvals = createAntigravityApprovalBroker({ ...(options.approvalTimeoutMs ? { ttlMs: options.approvalTimeoutMs } : {}) });
  const resolveProjectPath = options.resolveProjectPath ?? (async (slug: string) => {
    const result = await createProjectManager({ homePath: options.homePath }).getProject(slug);
    return result.ok ? result.project.localPath : null;
  });
  const resolveWorktreePath = options.resolveWorktreePath ?? (async (slug: string, id: string) => {
    const result = await createWorktreeManager({ homePath: options.homePath }).listWorktrees(slug);
    return result.ok ? result.worktrees.find(candidate => candidate.id === id)?.path ?? null : null;
  });

  /** Admission happens before any process exists: read-only, signed in, a listed model, and a working sandbox. */
  async function admit(input: TurnInput): Promise<Admission | Safe> {
    if ((input.sandboxMode ?? "workspace_write") !== "read_only") return ERRORS.sandbox;
    const probe = await options.probe({ maxAgeMs: PROBE_MAX_AGE_MS });
    if (probe.state === "signed_out") return ERRORS.signedOut;
    if (probe.state === "missing") return ERRORS.missing;
    if (probe.state !== "ready") return ERRORS.unavailable;
    const selected = !input.model || input.model === "provider-default" ? probe.defaultModelId : input.model;
    if (!probe.models.some(model => model.id === selected)) return ERRORS.model;
    const prompt = promptFor(input.message, input.attachments, { homePath: options.homePath, executionRoot: input.cwd });
    if (prompt === null) return ERRORS.request;
    const executable = await resolveExecutable();
    if (!executable) return ERRORS.missing;
    const bubblewrap = await resolveBubblewrap();
    if (!bubblewrap) return ERRORS.confinement;
    const sandbox = await prepareSandbox({ homePath: options.homePath, workspace: input.cwd, executable });
    if (!sandbox.ok) {
      logCodingAgentWarning("Antigravity sandbox refused the run", new Error(sandbox.reason));
      return sandbox.reason === "home" ? ERRORS.project : ERRORS.confinement;
    }
    return { bubblewrap, args: sandbox.args, workspace: sandbox.workspace, modelId: selected.slice("antigravity:".length), prompt };
  }

  async function runTurn(input: TurnInput): Promise<TurnResult> {
    let admission: Admission | Safe;
    try { admission = await admit(input); } catch (error: unknown) {
      logCodingAgentWarning("Antigravity admission failed", error);
      admission = ERRORS.unavailable;
    }
    if (input.signal?.aborted) return { events: [], outcome: "aborted" };
    if ("code" in admission) return { events: [], outcome: "failed", error: admission };
    const admitted = admission;
    return await new Promise<TurnResult>((resolve) => {
      let child: AntigravityProcess;
      try { child = spawnFn(admitted.bubblewrap, admitted.args, { cwd: admitted.workspace, env }); } catch (error: unknown) {
        logCodingAgentWarning("Antigravity spawn failed", error);
        resolve({ events: [], outcome: "failed", error: ERRORS.failed });
        return;
      }
      const normalizer = createAntigravityAcpNormalizer({ threadId: input.threadId, scope: input.scope, now: input.now, nextEventId: input.nextEventId });
      const events: AgentThreadEvent[] = [];
      const publisher = input.publishEvents ? createCodingPreviewPublisher(input.publishEvents, MAX_EVENTS, {
        signal: input.signal, onFailure: error => { logCodingAgentWarning("Antigravity event publish failed", error); stop("failure", ERRORS.failed); },
      }) : undefined;
      let settled = false;
      let stopReason: "abort" | "failure" | undefined;
      let error: Safe | undefined;
      let sessionId: string | undefined;
      let promptResult: PromptResult | undefined;
      let truncated = false;
      let stderr = "";
      let exited = false;
      let stdoutEnded = false;
      let escalation: ReturnType<typeof setTimeout> | undefined;
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      const resumeState = (id: string) => ({ conversationId: JSON.stringify(ResumeStateSchema.parse({ v: 1, c: id, d: input.cwd })) });

      function emit(list: AgentThreadEvent[]) {
        if (list.length === 0) return;
        if (publisher) publisher.queue({ events: list });
        else if (events.length + list.length <= MAX_EVENTS) events.push(...list);
        else truncated = true;
      }

      const client = createAntigravityAcpClient({
        write: line => { child.stdin.write(line); },
        permissionPolicy: async (request, signal) => {
          if (!sessionId || request.sessionId !== sessionId) return denyAntigravityPermissions(request, signal);
          // Without a live event stream nobody can be asked, so the action is refused visibly.
          if (!publisher) {
            emit(normalizer.refused(request.kind));
            return denyAntigravityPermissions(request, signal);
          }
          return approvals.request({ threadId: input.threadId, kind: request.kind, allowOnce: request.allowOnce, signal,
            ...(request.commandLine === undefined ? {} : { commandLine: request.commandLine }),
            now: input.now, nextEventId: input.nextEventId, emit });
        },
        onUpdate: update => {
          if (!sessionId || update.sessionId !== sessionId) return;
          const normalized = normalizer.push(update.update);
          truncated ||= normalized.truncated === true;
          emit(normalized.events);
        },
        onFatal: () => stop("failure", ERRORS.protocol),
      });

      /** Close stdin so agy exits on its own, then escalate to SIGTERM and SIGKILL. */
      function shutdown() {
        if (escalation || settled) return;
        try { child.stdin.end(); } catch (endError: unknown) { logCodingAgentWarning("Antigravity input close failed", endError); }
        escalation = setTimeout(() => {
          try { child.kill("SIGTERM"); } catch (killError: unknown) { logCodingAgentWarning("Antigravity termination failed", killError); }
          escalation = setTimeout(() => {
            try { child.kill("SIGKILL"); } catch (killError: unknown) { logCodingAgentWarning("Antigravity forced termination failed", killError); }
            finish();
          }, killGraceMs);
          escalation.unref?.();
        }, killGraceMs);
        escalation.unref?.();
      }

      function stop(reason: "abort" | "failure", safeError?: Safe) {
        if (stopReason || settled) return;
        stopReason = reason;
        error ??= safeError;
        clearTimeout(turnTimer);
        if (reason === "abort") publisher?.abort();
        if (sessionId) client.cancel(sessionId);
        shutdown();
      }

      const turnTimer = setTimeout(() => stop("failure", ERRORS.turnTimeout), turnTimeoutMs);
      turnTimer.unref?.();
      const tracked = { abort: () => stop("abort"), evict: () => stop("failure", ERRORS.failed) };
      while (active.size >= MAX_ACTIVE_PROCESSES) {
        const oldest = active.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        active.get(oldest)?.evict();
        active.delete(oldest);
      }
      active.set(input.threadId, tracked);

      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(turnTimer); clearTimeout(escalation); clearTimeout(drainTimer);
        input.signal?.removeEventListener("abort", tracked.abort);
        if (active.get(input.threadId) === tracked) active.delete(input.threadId);
        client.close(new AntigravityAcpError("closed", "Antigravity exited"));
        emit(normalizer.finish());
        let outcome: TurnResult["outcome"] = "failed";
        if (stopReason === "abort") outcome = "aborted";
        else if (!stopReason && !error && promptResult) {
          if (promptResult.stopReason === "refusal") error = ERRORS.refused;
          else if (promptResult.stopReason !== "cancelled") outcome = "completed";
        }
        if (outcome === "failed") {
          error ??= ERRORS.failed;
          if (stderr.trim()) logCodingAgentWarning("Antigravity run failed", new Error(`stderr=${stderr.slice(0, 512)}`));
        }
        void Promise.resolve(publisher?.finished()).then(() => {
          if (publisher?.failure !== undefined && outcome !== "aborted") {
            resolve({ events: [], outcome: "failed", error: ERRORS.failed, ...(sessionId ? { sessionId } : {}) });
            return;
          }
          resolve({ events, outcome, ...(outcome === "failed" ? { error } : {}), ...(sessionId ? { sessionId } : {}),
            previewTruncated: truncated || publisher?.truncated });
        });
      }

      child.stdin.on("error", inputError => {
        logCodingAgentWarning("Antigravity input failed", inputError);
        client.close(new AntigravityAcpError("closed", "Antigravity input closed"));
      });
      child.stdout.on("data", chunk => client.receive(chunk));
      const ended = () => {
        if (stdoutEnded) return;
        stdoutEnded = true;
        client.end();
        if (exited) finish();
      };
      child.stdout.once("end", ended);
      child.stdout.once("close", ended);
      child.stderr.on("data", chunk => {
        if (stderr.length < MAX_STDERR_CHARS) stderr += chunk.toString("utf8").slice(0, MAX_STDERR_CHARS - stderr.length);
      });
      child.once("exit", () => {
        exited = true;
        if (stdoutEnded) finish();
        else { drainTimer = setTimeout(finish, killGraceMs); drainTimer.unref?.(); }
      });
      child.once("error", spawnError => {
        logCodingAgentWarning("Antigravity process failed", spawnError);
        error ??= ERRORS.failed;
        exited = true;
        finish();
      });

      let phase: Phase = "initialize";
      async function drive() {
        const initialized = await client.request("initialize", {
          protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        }, InitializeResultSchema, { timeoutMs: initTimeoutMs });
        phase = "session";
        let opened: z.infer<typeof SessionResultSchema>;
        let id: string;
        if (input.resumeSessionId) {
          if (initialized.agentCapabilities?.sessionCapabilities?.resume === undefined) throw new TurnFailure(ERRORS.session);
          try {
            opened = await client.request("session/resume", { sessionId: input.resumeSessionId, cwd: input.cwd, mcpServers: [] }, SessionResultSchema);
          } catch (resumeError: unknown) {
            if (resumeError instanceof AntigravityAcpError && resumeError.kind === "remote") throw new TurnFailure(ERRORS.session);
            throw resumeError;
          }
          if (opened.sessionId !== undefined && opened.sessionId !== input.resumeSessionId) throw new TurnFailure(ERRORS.protocol);
          id = input.resumeSessionId;
        } else {
          opened = await client.request("session/new", { cwd: input.cwd, mcpServers: [] }, SessionResultSchema);
          if (!opened.sessionId) throw new TurnFailure(ERRORS.protocol);
          id = opened.sessionId;
        }
        sessionId = id;
        publisher?.queue({ events: [], resumeState: resumeState(id) });
        phase = "model";
        if (opened.models && !opened.models.availableModels.some(model => model.modelId === admitted.modelId)) throw new TurnFailure(ERRORS.model);
        await client.request("session/set_model", { sessionId: id, modelId: admitted.modelId }, z.looseObject({}));
        phase = "prompt";
        promptResult = await client.request("session/prompt", { sessionId: id, prompt: [{ type: "text", text: admitted.prompt }] },
          PromptResultSchema, { timeoutMs: turnTimeoutMs });
        const usage = antigravityTokenUsage(promptResult.usage);
        if (usage && publisher) publisher.queue({ events: [], resumeState: resumeState(id), tokenUsage: usage });
      }
      void drive().then(shutdown, (driveError: unknown) => {
        if (!stopReason && !settled) stop("failure", failureFor(driveError, phase));
      });
      if (input.signal?.aborted) tracked.abort();
      else input.signal?.addEventListener("abort", tracked.abort, { once: true });
    });
  }

  async function cwdFor(projectId?: string, worktreeId?: string): Promise<string | null> {
    if (projectId && worktreeId) return resolveWorktreePath(projectId, worktreeId);
    if (projectId) return resolveProjectPath(projectId);
    return options.homePath;
  }

  function parseResume(raw: string): z.infer<typeof ResumeStateSchema> | null {
    try { return ResumeStateSchema.parse(JSON.parse(raw)); } catch (error: unknown) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError)) logCodingAgentWarning("Antigravity resume parse failed", error);
      return null;
    }
  }

  return {
    providerId: "antigravity",
    initialRunExecution: "background",
    async getSummary({ now }) {
      const probe = await options.probe();
      const ready = probe.state === "ready";
      return AgentProviderSummarySchema.parse({
        id: "antigravity", displayName: "Antigravity", kind: "custom",
        availability: ready ? "available" : probe.state === "signed_out" ? "auth_required" : probe.state === "missing" ? "setup_required" : "unavailable",
        installStatus: probe.state === "missing" ? "missing" : probe.state === "unavailable" ? "unknown" : "installed",
        authStatus: ready ? "authenticated" : probe.state === "signed_out" ? "missing" : "unknown",
        supportedModes: ["default"], defaultMode: "default", setupActions: [], lastCheckedAt: now().toISOString(),
      });
    },
    async healthCheck({ now, principal, signal }) {
      return { ok: (await this.getSummary!({ now, principal, signal })).availability === "available" };
    },
    async startThread({ thread, request, signal, now, nextEventId, publishEvents }) {
      let cwd: string | null = null;
      try { cwd = await cwdFor(request.projectId, request.worktreeId); } catch (error: unknown) {
        logCodingAgentWarning("Antigravity workspace resolution failed", error);
      }
      if (!cwd) return { events: [errorEvent(thread.id, ERRORS.failed, now, nextEventId), ...lifecycleEvents(thread.id, "failed", now, nextEventId)] };
      const running = AgentThreadEventSchema.parse({ ...eventBase(thread.id, now, nextEventId), type: "thread.status", status: "running" });
      if (publishEvents) await publishEvents({ events: [running] });
      const run = await runTurn({ threadId: thread.id, scope: thread.id, message: request.prompt, attachments: request.attachments,
        model: request.model, sandboxMode: request.sandboxMode, cwd, signal, now, nextEventId, publishEvents });
      const resume = run.sessionId && run.outcome === "completed"
        ? JSON.stringify(ResumeStateSchema.parse({ v: 1, c: run.sessionId, d: cwd })) : undefined;
      return {
        events: [...(publishEvents ? [] : [running]), ...run.events,
          ...(run.previewTruncated ? codingPreviewOmissionNotice({ threadId: thread.id, scope: thread.id, now, nextEventId }) : []),
          ...(run.error ? [errorEvent(thread.id, run.error, now, nextEventId)] : []),
          ...lifecycleEvents(thread.id, run.outcome, now, nextEventId)],
        ...(resume ? { resumeState: { conversationId: resume } } : {}),
      };
    },
    async resumeTurn({ thread, turn, resumeState, signal, now, nextEventId, publishEvents }) {
      const resume = parseResume(resumeState.conversationId);
      if (!resume) return { events: [errorEvent(thread.id, ERRORS.protocol, now, nextEventId)], outcome: "failed", resumeState };
      const run = await runTurn({ threadId: thread.id, scope: turn.turnId, message: turn.message, attachments: turn.attachments,
        model: turn.model, sandboxMode: turn.sandboxMode, cwd: resume.d, resumeSessionId: resume.c, signal, now, nextEventId, publishEvents });
      return {
        events: [...run.events,
          ...(run.previewTruncated ? codingPreviewOmissionNotice({ threadId: thread.id, scope: turn.turnId, now, nextEventId }) : []),
          ...(run.error ? [errorEvent(thread.id, run.error, now, nextEventId)] : [])],
        outcome: run.outcome, resumeState,
      };
    },
    abortThread({ thread, now, nextEventId }) {
      active.get(thread.id)?.abort();
      return lifecycleEvents(thread.id, "aborted", now, nextEventId);
    },
    submitApproval({ thread, approvalId, request, now, nextEventId }) {
      return approvals.submit({ threadId: thread.id, approvalId, request, now, nextEventId });
    },
  };
}
