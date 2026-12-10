import { createCodingOutputBuffer } from "./coding-output-buffer.js";
import { codingPreviewOmissionNotice, createCodingPreviewPublisher } from "./coding-preview-publisher.js";
import { CODING_PREPARATION_TIMEOUT_MS, explicitCodingRunTimeout, remainingCodingRunTimeout } from "./coding-run-lifetime.js";
import { createPiInputControl } from "./pi-input-control.js";
import { createPiRoutinePrompt, preparePiRoutineSource } from "./pi-routine-launch.js";
import type { Duplex } from "node:stream";
import { createPiOwnedExtension } from "./pi-owned-extension.js";
import {
  PI_READ_ONLY_TOOLS,
  PI_SUPERVISED_TOOLS,
  createPiApprovalControl,
  piPermissionProfile,
  type PiPermissionProfile,
} from "./pi-permissions.js";
import { createPiRunCollector, type PiCollectedRun } from "./pi-run-collector.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod/v4";
import {
  AgentProviderSummarySchema,
  AgentThreadEventSchema,
  ProviderIdSchema,
  SafeSetupActionSchema,
  type AgentAttachment,
  type AgentThreadEvent,
  type ApprovalDecisionRequest,
  type UserInputAnswerRequest,
  type SafeSetupAction,
} from "@matrix-os/contracts";
import { createProjectManager } from "../project-manager.js";
import { createWorktreeManager } from "../worktree-manager.js";
import { safeDisplayPath } from "../chat/safe-activity-projection.js";
import { logCodingAgentWarning } from "./diagnostics.js";
import { spawnIsolatedProviderProcess } from "./provider-process-isolation.js";
import {
  buildPiChildEnvironment,
  resolvePiCommand,
} from "./pi-process-environment.js";
import { preparePiRunEnvironment } from "./managed-harness-process-config.js";
import type {
  CodingHarnessCredentialLaunch,
  CodingHarnessCredentialResolver,
} from "./harness-credentials.js";
import { hasNativeHarnessAuth } from "./native-harness-auth.js";
import type {
  CodingAgentProviderAdapter,
  CodingAgentProviderEventPublisher,
} from "./provider-adapter.js";

/** Native Pi RPC: stdin prompts and dialog answers preserve the native session.
 * Only explicit OS-owned extensions are loaded; owner extensions stay disabled.
 */

const DEFAULT_KILL_GRACE_MS = 2_000;
const PROBE_TIMEOUT_MS = 1_500;
const MAX_ACTIVE_PROCESSES = 100;
const MAX_EVENTS_PER_RUN = 480;
const MAX_STDERR_CHARS = 8_192;
const MAX_STDOUT_FRAME_BYTES = 8 * 1024 * 1024;
const MAX_PI_PROMPT_BYTES = 128 * 1024;
const SESSION_ID_PATTERN = /^[0-9a-fA-F-]{36}$/;

const PiResumeStateSchema = z.object({
  s: z.string().regex(SESSION_ID_PATTERN),
  c: z.string().min(1).max(400).startsWith("/"),
}).strict();

export interface PiSpawnOptions {
  cwd: string;
  env: Record<string, string>;
  routineFd?: boolean;
}

export interface PiChildProcess {
  stdin?: { write(line: string): boolean; on?(event: "error", listener: (error: Error) => void): void };
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): void; on(event: "end" | "close", listener: () => void): void };
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): void };
  stdio?: readonly unknown[];
  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: "error", listener: (err: Error) => void): void;
  kill(signal: NodeJS.Signals): void;
}

export type PiSpawnFn = (command: string, args: string[], options: PiSpawnOptions) => PiChildProcess;

export type PiRunCommandFn = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; env?: Record<string, string> },
) => Promise<{ stdout: string; stderr: string }>;

export interface PiCodingAgentProviderOptions {
  homePath: string;
  providerId?: string;
  command?: string;
  spawnFn?: PiSpawnFn;
  runCommand?: PiRunCommandFn;
  env?: Record<string, string>;
  resolveProjectPath?: (projectSlug: string) => Promise<string | null>;
  resolveWorktreePath?: (projectSlug: string, worktreeId: string) => Promise<string | null>;
  /** Optional trusted caller timebox; omitted for ordinary owner turns. */
  runTimeoutMs?: number;
  killGraceMs?: number;
  maxEvents?: number;
  resolveCredentialLaunch?: CodingHarnessCredentialResolver;
}

const execFileAsync = promisify(execFile);

const defaultRunCommand: PiRunCommandFn = async (command, args, options) => {
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: options.cwd,
    timeout: options.timeout,
    env: options.env,
    encoding: "utf-8",
    maxBuffer: 1024 * 1024,
  });
  return { stdout, stderr };
};

const defaultSpawnFn: PiSpawnFn = (command, args, options) =>
  spawnIsolatedProviderProcess(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: options.routineFd ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });

type PiCredentialResolution =
  | { kind: "resolved"; launch: CodingHarnessCredentialLaunch | undefined }
  | { kind: "aborted" }
  | { kind: "timed_out" }
  | { kind: "failed"; error: unknown };

function interruptedCredentialResolution(signal: AbortSignal | undefined): PiCredentialResolution {
  const reason = signal?.reason;
  return typeof reason === "object" && reason !== null && "name" in reason
      && reason.name === "TimeoutError"
    ? { kind: "timed_out" }
    : { kind: "aborted" };
}

async function resolveCredentialsWithinRun(input: {
  resolver: CodingHarnessCredentialResolver | undefined;
  signal?: AbortSignal;
  timeoutMs: number;
}): Promise<PiCredentialResolution> {
  const resolver = input.resolver;
  if (!resolver) {
    return input.signal?.aborted
      ? interruptedCredentialResolution(input.signal)
      : { kind: "resolved", launch: undefined };
  }
  return await new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => finish(interruptedCredentialResolution(input.signal));
    const finish = (result: PiCredentialResolution) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    if (input.signal?.aborted) {
      finish(interruptedCredentialResolution(input.signal));
      return;
    }
    input.signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish({ kind: "timed_out" }), input.timeoutMs);
    timer.unref?.();

    let pending: Promise<CodingHarnessCredentialLaunch>;
    try {
      pending = resolver(input.signal);
    } catch (error: unknown) {
      finish({ kind: "failed", error });
      return;
    }
    void pending.then(
      (launch) => finish({ kind: "resolved", launch }),
      (error: unknown) => finish({ kind: "failed", error }),
    );
  });
}

function piPromptWithReferences(
  message: string,
  attachments: AgentAttachment[] | undefined,
  options: { homePath: string; executionRoot: string },
): string {
  const references = (attachments ?? [])
    .filter((attachment) => attachment.kind === "file" || attachment.kind === "structured_ref")
    .map((attachment) => {
      const path = safeDisplayPath(attachment.path, options);
      return `- ${attachment.label}${path ? `: ${path}` : ""}`;
    });
  const prompt = references.length > 0
    ? `${message}\n\nContext references:\n${references.join("\n")}`
    : message;
  if (Buffer.byteLength(prompt, "utf-8") > MAX_PI_PROMPT_BYTES) {
    throw new Error("Pi provider prompt is too large");
  }
  return prompt;
}

// Pi's built-in tools are `read`, `bash`, `edit`, and `write`, and `bash` can
// write anywhere regardless of cwd. Pi has no sandbox, so a run is either
// read-only (only `read` is declared) or supervised (bash/edit/write are
// declared and the Matrix permission gate asks the owner before each call).
// Any other mode is refused rather than run unconfined; see pi-permissions.ts.

interface PiRunInput {
  threadId: string;
  permissionProfile: PiPermissionProfile;
  scope: string;
  messageIdentity?: { next: number };
  prompt: string;
  cwd: string;
  sessionId: string;
  model?: string;
  signal?: AbortSignal;
  now: () => Date;
  nextEventId: () => string;
  publishEvents?: CodingAgentProviderEventPublisher;
}

function piModelArguments(reference: string | undefined): string[] {
  if (reference === undefined || reference === "provider-default") return [];
  const separator = reference.indexOf(":");
  if (separator < 1 || separator === reference.length - 1) return ["--model", reference];
  return ["--provider", reference.slice(0, separator), "--model", reference.slice(separator + 1)];
}

interface PiRunResult {
  events: AgentThreadEvent[];
  previewTruncated?: boolean;
  outcome: "completed" | "failed" | "aborted";
  sessionId: string;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function visibleSetupCommand(command: string): string {
  const foreground = [
    'export MATRIX_NODE_PREFIX="${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}"',
    'export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"',
    command,
    'exec "${SHELL:-sh}" -l',
  ].join("; ");
  return `sh -lc ${shellQuote(foreground)}`;
}

export function createPiCodingAgentProvider(options: PiCodingAgentProviderOptions): CodingAgentProviderAdapter {
  const providerId = ProviderIdSchema.parse(options.providerId ?? "pi");
  const command = resolvePiCommand(options.command, options.env);
  const homePath = options.homePath;
  const spawnFn = options.spawnFn ?? defaultSpawnFn;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const runTimeoutMs = explicitCodingRunTimeout(options.runTimeoutMs);
  const killGraceMs = Math.max(1, Math.min(options.killGraceMs ?? DEFAULT_KILL_GRACE_MS, 30_000));
  const maxEvents = Math.max(1, Math.min(options.maxEvents ?? MAX_EVENTS_PER_RUN, MAX_EVENTS_PER_RUN));
  type ActiveProcess = {
    abort: () => void; steer: (message: string) => void;
    submitInput: (id: string, answer: UserInputAnswerRequest) => AgentThreadEvent[]; deferInput: (id: string) => void;
    submitApproval: (id: string, decision: Pick<ApprovalDecisionRequest, "decision" | "correlationId">) => void;
  };
  const activeProcesses = new Map<string, ActiveProcess>();

  const resolveProjectPath = options.resolveProjectPath ?? (async (projectSlug: string) => {
    const projects = createProjectManager({ homePath });
    const result = await projects.getProject(projectSlug);
    return result.ok ? result.project.localPath : null;
  });
  const resolveWorktreePath = options.resolveWorktreePath ?? (async (projectSlug: string, worktreeId: string) => {
    const worktrees = createWorktreeManager({ homePath });
    const listed = await worktrees.listWorktrees(projectSlug);
    if (!listed.ok) return null;
    return listed.worktrees.find((candidate) => candidate.id === worktreeId)?.path ?? null;
  });

  function trackProcess(threadId: string, tracked: ActiveProcess): ActiveProcess {
    if (activeProcesses.size >= MAX_ACTIVE_PROCESSES) {
      const oldest = activeProcesses.keys().next().value as string | undefined;
      if (oldest) {
        const stale = activeProcesses.get(oldest);
        activeProcesses.delete(oldest);
        try {
          stale?.abort();
        } catch (err: unknown) {
          logCodingAgentWarning("pi provider stale process eviction failed", err);
        }
      }
    }
    activeProcesses.set(threadId, tracked);
    return tracked;
  }

  function untrackProcess(
    threadId: string,
    tracked: ActiveProcess,
  ): void {
    if (activeProcesses.get(threadId) === tracked) activeProcesses.delete(threadId);
  }

  function terminate(
    proc: PiChildProcess,
    killTimer: { current?: ReturnType<typeof setTimeout> },
    afterKill: () => void,
  ): void {
    try {
      proc.kill("SIGTERM");
    } catch (err: unknown) {
      logCodingAgentWarning("pi provider SIGTERM failed", err);
    }
    killTimer.current = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch (err: unknown) {
        logCodingAgentWarning("pi provider SIGKILL failed", err);
      } finally {
        afterKill();
      }
    }, killGraceMs);
    killTimer.current.unref?.();
  }

  async function runPi(input: PiRunInput): Promise<PiRunResult> {
    const runDeadline = runTimeoutMs === undefined ? undefined : Date.now() + runTimeoutMs;
    // A steered process continues the same canonical Run. Its responses must
    // not reuse identities already committed by an earlier process.
    const messageIdentity = input.messageIdentity ?? { next: 0 };
    const supervised = input.permissionProfile === "supervised";
    const collector = createPiRunCollector({
      threadId: input.threadId,
      scope: input.scope,
      messageIdentity,
      homePath: options.homePath,
      executionRoot: input.cwd,
      now: input.now,
      nextEventId: input.nextEventId,
      maxEvents,
      streaming: input.publishEvents !== undefined,
    });
    const args = [
      "--mode", "rpc",
      // Keep canonical runs independent from owner extensions, skills, prompt
      // templates, context files, update checks, and telemetry. Native auth and
      // the explicitly selected model still come from the owner-local HOME.
      "--offline",
      "--no-extensions",
      "--no-skills",
      "--no-prompt-templates",
      "--no-context-files",
      // Pi exposes no `--sandbox` flag. Read-only runs declare only `read`;
      // supervised runs also declare bash/edit/write, and the default-deny
      // permission gate (loaded last, below) asks the owner before each call.
      "--tools", (supervised ? PI_SUPERVISED_TOOLS : PI_READ_ONLY_TOOLS).join(","),
      // Pi's file-trust switch: ignore project-local extensions, skills, and
      // context files from cloned repositories. This is NOT a tool-approval
      // bypass -- dropping it would make Pi trust untrusted repo config.
      "--no-approve",
      ...piModelArguments(input.model),
      "--session-id", input.sessionId,
    ];
    const credentialResolution = await resolveCredentialsWithinRun({
      resolver: options.resolveCredentialLaunch,
      signal: input.signal,
      timeoutMs: runTimeoutMs ?? CODING_PREPARATION_TIMEOUT_MS,
    });
    if (credentialResolution.kind === "aborted") {
      return { events: [], outcome: "aborted", sessionId: input.sessionId };
    }
    if (credentialResolution.kind === "timed_out") {
      return { events: [], outcome: "failed", sessionId: input.sessionId };
    }
    if (credentialResolution.kind === "failed") {
      logCodingAgentWarning("pi provider credential resolution failed", credentialResolution.error);
      return { events: [], outcome: "failed", sessionId: input.sessionId };
    }
    const credentialLaunch = credentialResolution.launch;
    const env = await preparePiRunEnvironment({
      homePath,
      baseEnvironment: options.env,
      credentials: credentialLaunch?.env,
    });
    const remainingRunTimeoutMs = remainingCodingRunTimeout(runDeadline, credentialLaunch?.maxRunMs);

    const routineSource = await preparePiRoutineSource({ command, cwd: input.cwd, env, runCommand });
    const extension = await createPiOwnedExtension({ routines: routineSource !== undefined, permissionGate: supervised });
    if (extension.routinePath) { args[args.indexOf("--tools") + 1] = [...(supervised ? PI_SUPERVISED_TOOLS : PI_READ_ONLY_TOOLS), "matrix_routines"].join(","); args.push("--extension", extension.routinePath); }
    args.push("--extension", extension.path);
    if (supervised) {
      // Last, so no later tool_call handler can change an input the owner approved.
      if (!extension.gatePath) {
        routineSource?.end(); await extension.dispose();
        logCodingAgentWarning("pi permission gate unavailable", new Error("gate extension missing"));
        return { events: [], outcome: "failed", sessionId: input.sessionId };
      }
      args.push("--extension", extension.gatePath);
    }
    try {
    return await new Promise<PiRunResult>((resolve) => {
      let proc: PiChildProcess;
      try {
        proc = spawnFn(command, args, { cwd: input.cwd, env, ...(routineSource ? { routineFd: true } : {}) });
      } catch (err: unknown) {
        routineSource?.end();
        logCodingAgentWarning("pi provider spawn failed", err);
        resolve({ events: [], outcome: "failed", sessionId: input.sessionId });
        return;
      }
      let settled = false;
      let terminationReason: "user_abort" | "timeout" | "failure" | undefined;
      const outputBuffer = createCodingOutputBuffer(MAX_STDOUT_FRAME_BYTES);
      let stderrText = "";
      const publisher = input.publishEvents ? createCodingPreviewPublisher(input.publishEvents, 480, {
        signal: input.signal,
        onFailure: error => { logCodingAgentWarning("pi provider event publish failed", error); requestTermination("failure"); },
      }) : undefined;
      const killTimer: { current?: ReturnType<typeof setTimeout> } = {};

      function queueEvents(events: AgentThreadEvent[]): void {
        if (events.length) publisher?.queue({ events });
      }

      function drainCollector(): void {
        if (input.publishEvents) queueEvents(collector.drain());
      }

      function finishCollector(): PiCollectedRun {
        const collected = collector.finish();
        if (!input.publishEvents) return collected;
        queueEvents(collected.events);
        return { ...collected, events: [] };
      }

      const timeoutTimer = remainingRunTimeoutMs === undefined ? undefined : setTimeout(() => {
        requestTermination("timeout");
      }, remainingRunTimeoutMs);
      timeoutTimer?.unref?.();

      const onAbort = () => {
        requestTermination("user_abort");
      };
      function write(frame: Record<string, unknown>): void {
        if (settled || terminationReason || !proc.stdin) throw new Error("Pi input stream unavailable");
        proc.stdin.write(`${JSON.stringify(frame)}\n`);
      }
      const inputControl = createPiInputControl({ threadId: input.threadId, now: input.now,
        nextEventId: input.nextEventId, write, emit: queueEvents });
      const approvals = createPiApprovalControl({ profile: input.permissionProfile, threadId: input.threadId, homePath,
        now: input.now, nextEventId: input.nextEventId, write, emit: queueEvents });
      const routinePrompt = createPiRoutinePrompt({ source: routineSource, fd: proc.stdio?.[3] as Duplex | undefined, sessionId: input.sessionId, cwd: input.cwd, write, prompt: () => write({ type: "prompt", message: input.prompt }) });
      const onSteer = (message: string) => { routinePrompt.beforeSteer(); write({ type: "steer", message }); };
      const onApproval: ActiveProcess["submitApproval"] = (approvalId, decision) => {
        if (settled || terminationReason || !approvals.submit(approvalId, decision)) throw new Error("Pi approval unavailable");
      };
      const trackedProcess = trackProcess(input.threadId, { abort: onAbort, steer: onSteer, submitInput: inputControl.submit, deferInput: inputControl.defer, submitApproval: onApproval });
      if (input.signal) {
        if (input.signal.aborted) onAbort();
        else input.signal.addEventListener("abort", onAbort, { once: true });
      }

      function settle(result: PiRunResult): void {
        if (settled) return;
        routinePrompt.end();
        settled = true;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (killTimer.current) clearTimeout(killTimer.current);
        inputControl.dispose();
        approvals.dispose();
        void (publisher?.finished() ?? Promise.resolve()).then(async () => {
          input.signal?.removeEventListener("abort", onAbort);
          untrackProcess(input.threadId, trackedProcess);
          if (terminationReason === "user_abort") {
            resolve({ ...result, outcome: "aborted" });
            return;
          }
          if (publisher?.failure !== undefined) {
            logCodingAgentWarning("pi provider event publish failed", publisher.failure);
            resolve({ ...result, events: [], outcome: "failed" });
            return;
          }
          resolve({ ...result, previewTruncated: collector.truncated || publisher?.truncated });
        });
      }

      function settleAfterForcedTermination(): void {
        if (settled) return;
        const collected = finishCollector();
        const sessionId = collected.sessionId ?? input.sessionId;
        if (terminationReason === "timeout") {
          logCodingAgentWarning("pi provider run cut off", new Error(`run bounded at ${remainingRunTimeoutMs}ms`));
        }
        settle({
          events: collected.events,
          outcome: terminationReason === "user_abort" ? "aborted" : "failed",
          sessionId,
        });
      }

      function requestTermination(reason: NonNullable<typeof terminationReason>): void {
        routinePrompt.end();
        if (terminationReason) return;
        if (settled) {
          if (reason === "user_abort") { terminationReason = reason; publisher?.abort(); }
          return;
        }
        // Pending tool calls are answered "not allowed" before Pi is told to abort.
        approvals.close();
        try { write({ type: "abort" }); } catch (error: unknown) { logCodingAgentWarning("pi abort frame failed", error); }
        terminationReason = reason;
        publisher?.abort();
        inputControl.dispose();
        if (timeoutTimer) clearTimeout(timeoutTimer);
        terminate(proc, killTimer, settleAfterForcedTermination);
      }

      proc.stdout.on("data", (chunk: Buffer) => {
        if (settled || terminationReason) return;
        try {
          outputBuffer.push(chunk, line => {
            if (settled || terminationReason) return false;
            let frame: unknown;
            try { frame = JSON.parse(line); } catch (error: unknown) {
              if (!(error instanceof SyntaxError)) throw error;
            }
            if (routinePrompt.receive(frame) || approvals.receive(frame) || inputControl.receive(frame)) return;
            collector.feedLine(line);
            drainCollector();
            if (frame && typeof frame === "object" && "type" in frame) {
              if (frame.type === "response" && "success" in frame && frame.success === false) requestTermination("failure");
              if (frame.type === "agent_settled" && !terminationReason) {
                const collected = finishCollector();
                settle({ events: collected.events, outcome: collected.outcome, sessionId: collected.sessionId ?? input.sessionId });
                terminate(proc, killTimer, () => {});
              }
            }
          });
        } catch (error: unknown) {
          logCodingAgentWarning("pi output frame rejected", error);
          requestTermination("failure");
        }
      });
      proc.stderr.on("data", (chunk: Buffer) => {
        if (settled) return;
        if (stderrText.length < MAX_STDERR_CHARS) {
          stderrText += chunk.toString("utf-8").slice(0, MAX_STDERR_CHARS - stderrText.length);
        }
      });
      proc.stdout.on("end", () => routinePrompt.end());
      proc.stdout.on("close", () => routinePrompt.end());
      proc.once("error", (err: Error) => {
        routinePrompt.end();
        logCodingAgentWarning("pi provider process error", err);
        settle({ events: [], outcome: "failed", sessionId: input.sessionId });
      });
      proc.once("exit", (code: number | null) => {
        routinePrompt.end();
        if (killTimer.current) clearTimeout(killTimer.current);
        if (settled) return;
        try {
          const tail = terminationReason ? "" : outputBuffer.finish().trim();
          if (tail.length > 0) {
            collector.feedLine(tail);
            drainCollector();
          }
        } catch (error: unknown) {
          logCodingAgentWarning("pi final output frame rejected", error);
          terminationReason = "failure";
        }
        const collected = finishCollector();
        const sessionId = collected.sessionId ?? input.sessionId;
        if (terminationReason === "user_abort") {
          settle({ events: collected.events, outcome: "aborted", sessionId });
          return;
        }
        if (terminationReason === "timeout") {
          logCodingAgentWarning("pi provider run cut off", new Error(`run bounded at ${remainingRunTimeoutMs}ms`));
          settle({ events: collected.events, outcome: "failed", sessionId });
          return;
        }
        if (terminationReason === "failure") {
          settle({ events: collected.events, outcome: "failed", sessionId });
          return;
        }
        if (code !== 0) {
          logCodingAgentWarning("pi provider run failed", new Error(`exit=${code} stderr=${stderrText.slice(0, 512)}`));
          settle({ events: collected.events, outcome: "failed", sessionId });
          return;
        }
        settle({ events: collected.events, outcome: collected.outcome, sessionId });
      });
      proc.stdin?.on?.("error", (error) => {
        logCodingAgentWarning("pi input stream failed", error);
        requestTermination("failure");
      });
      try { routinePrompt.start(); }
      catch (error: unknown) { logCodingAgentWarning("pi prompt failed", error); requestTermination("failure"); }
    });
    } finally { routineSource?.end(); await extension.dispose(); }
  }

  function statusEvent(input: {
    threadId: string;
    status: "running" | "completed" | "aborted";
    now: () => Date;
    nextEventId: () => string;
  }): AgentThreadEvent {
    return AgentThreadEventSchema.parse({
      type: "thread.status",
      eventId: input.nextEventId(),
      threadId: input.threadId,
      occurredAt: input.now().toISOString(),
      status: input.status,
    });
  }

  function completedEvent(input: {
    threadId: string;
    outcome: "completed" | "failed" | "aborted";
    now: () => Date;
    nextEventId: () => string;
  }): AgentThreadEvent {
    return AgentThreadEventSchema.parse({
      type: "thread.completed",
      eventId: input.nextEventId(),
      threadId: input.threadId,
      occurredAt: input.now().toISOString(),
      outcome: input.outcome,
    });
  }

  function safeRunFailureEvent(threadId: string, now: () => Date, nextEventId: () => string): AgentThreadEvent {
    return AgentThreadEventSchema.parse({
      type: "thread.error",
      eventId: nextEventId(),
      threadId,
      occurredAt: now().toISOString(),
      error: {
        code: "provider_run_failed",
        safeMessage: "Agent run could not continue. Try again.",
        retryable: true,
        recoveryActions: ["retry"],
      },
    });
  }

  // Refusing a sandbox mode is not a transient run failure, so it gets its own
  // non-retryable event instead of the generic "try again" message.
  function sandboxRefusedEvents(
    threadId: string,
    now: () => Date,
    nextEventId: () => string,
  ): AgentThreadEvent[] {
    return [
      AgentThreadEventSchema.parse({
        type: "thread.error",
        eventId: nextEventId(),
        threadId,
        occurredAt: now().toISOString(),
        error: {
          code: "sandbox_unavailable",
          safeMessage:
            "This agent can only run read-only, or ask before each change, on this computer. Start the chat in supervised mode.",
          retryable: false,
          recoveryActions: [],
        },
      }),
      completedEvent({ threadId, outcome: "failed", now, nextEventId }),
    ];
  }

  function terminalEvents(
    threadId: string,
    outcome: "completed" | "failed" | "aborted",
    now: () => Date,
    nextEventId: () => string,
  ): AgentThreadEvent[] {
    if (outcome === "completed") {
      return [
        statusEvent({ threadId, status: "completed", now, nextEventId }),
        completedEvent({ threadId, outcome: "completed", now, nextEventId }),
      ];
    }
    if (outcome === "aborted") {
      return [
        statusEvent({ threadId, status: "aborted", now, nextEventId }),
        completedEvent({ threadId, outcome: "aborted", now, nextEventId }),
      ];
    }
    return [
      safeRunFailureEvent(threadId, now, nextEventId),
      completedEvent({ threadId, outcome: "failed", now, nextEventId }),
    ];
  }

  function packResumeState(sessionId: string, cwd: string): string | null {
    const parsed = PiResumeStateSchema.safeParse({ s: sessionId, c: cwd });
    if (!parsed.success) {
      logCodingAgentWarning("pi provider resume state invalid", new Error("run returned invalid resume state"));
      return null;
    }
    return JSON.stringify(parsed.data);
  }

  function parseResumeState(raw: string): { sessionId: string; cwd: string | null } | null {
    try {
      const parsed = PiResumeStateSchema.safeParse(JSON.parse(raw));
      if (parsed.success) return { sessionId: parsed.data.s, cwd: parsed.data.c };
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) {
        logCodingAgentWarning("pi provider resume state parse failed", err);
      }
    }
    if (SESSION_ID_PATTERN.test(raw)) return { sessionId: raw, cwd: null };
    return null;
  }

  async function probeInstalled(): Promise<boolean> {
    try {
      await runCommand(command, ["--version"], {
        cwd: homePath,
        timeout: PROBE_TIMEOUT_MS,
        env: buildPiChildEnvironment({ ...options.env, HOME: homePath }),
      });
      return true;
    } catch (err: unknown) {
      logCodingAgentWarning("pi provider binary probe failed", err);
      return false;
    }
  }

  return {
    providerId,
    initialRunExecution: "background",

    async getSummary({ now }) {
      const installed = await probeInstalled();
      const authenticated = installed && await hasNativeHarnessAuth(homePath, "pi");
      return AgentProviderSummarySchema.parse({
        id: providerId,
        displayName: "Pi",
        kind: "pi",
        availability: authenticated ? "available" : installed ? "auth_required" : "unavailable",
        installStatus: installed ? "installed" : "missing",
        // Pi has no non-interactive auth command. Readiness checks only bounded
        // metadata at its fixed owner-local auth path; credential bytes stay CLI-owned.
        authStatus: authenticated ? "authenticated" : "unknown",
        supportedModes: ["default"],
        defaultMode: "default",
        setupActions: [],
        lastCheckedAt: now().toISOString(),
      });
    },

    async healthCheck() {
      return { ok: await probeInstalled() };
    },

    buildSetupAction(): SafeSetupAction[] {
      return SafeSetupActionSchema.array().max(2).parse([
        {
          id: "pi_install",
          kind: "foreground_terminal",
          label: "Install Pi",
          command: visibleSetupCommand(
            'npm install -g --prefix "$MATRIX_NODE_PREFIX" @earendil-works/pi-coding-agent@1.6.0',
          ),
        },
        {
          id: "pi_connect",
          kind: "foreground_terminal",
          label: "Connect Pi",
          command: visibleSetupCommand("pi"),
        },
      ]);
    },

    async startThread({ thread, request, signal, now, nextEventId, publishEvents }) {
      // Fail closed before resolving a workspace or spawning: Pi has no sandbox,
      // so only read-only and ask-before-each-change (supervised) runs can be
      // honoured. Anything else would run with the gateway account's
      // unrestricted filesystem access while the UI advertises a scoped mode.
      const permissionProfile = piPermissionProfile(request.sandboxMode, request.approvalPolicy);
      if (!permissionProfile) {
        logCodingAgentWarning(
          "pi provider refused unsupported sandbox mode",
          new Error(`unsupported sandbox mode: ${request.sandboxMode ?? "workspace_write"}`),
        );
        return { events: sandboxRefusedEvents(thread.id, now, nextEventId) };
      }

      let cwd: string | null = null;
      try {
        if (request.worktreeId && request.projectId) {
          cwd = await resolveWorktreePath(request.projectId, request.worktreeId);
        } else if (request.projectId) {
          cwd = await resolveProjectPath(request.projectId);
        } else {
          cwd = homePath;
        }
      } catch (err: unknown) {
        logCodingAgentWarning("pi provider workspace resolution failed", err);
        cwd = null;
      }
      if (!cwd) {
        return {
          events: terminalEvents(thread.id, "failed", now, nextEventId),
        };
      }

      const sessionId = randomUUID();
      const conversationId = packResumeState(sessionId, cwd);
      const runningEvent = statusEvent({ threadId: thread.id, status: "running", now, nextEventId });
      if (publishEvents) {
        await publishEvents({
          events: [runningEvent],
          ...(conversationId ? { resumeState: { conversationId } } : {}),
        });
      }
      let prompt: string;
      try {
        prompt = piPromptWithReferences(request.prompt, request.attachments, {
          homePath,
          executionRoot: cwd,
        });
      } catch (err: unknown) {
        logCodingAgentWarning("pi provider prompt construction failed", err);
        return { events: terminalEvents(thread.id, "failed", now, nextEventId) };
      }
      const run = await runPi({
        threadId: thread.id,
        permissionProfile,
        scope: thread.id,
        prompt,
        cwd,
        sessionId,
        model: request.model,
        signal,
        now,
        nextEventId,
        publishEvents,
      });
      const finalConversationId = packResumeState(run.sessionId, cwd);
      return {
        events: [
          ...(publishEvents ? [] : [runningEvent]),
          ...run.events,
          ...(run.previewTruncated ? codingPreviewOmissionNotice({ threadId: thread.id, scope: thread.id, now, nextEventId }) : []),
          ...terminalEvents(thread.id, run.outcome, now, nextEventId),
        ],
        ...(finalConversationId ? { resumeState: { conversationId: finalConversationId } } : {}),
      };
    },

    async resumeTurn({ thread, turn, resumeState, signal, now, nextEventId, publishEvents }) {
      const permissionProfile = piPermissionProfile(turn.sandboxMode, turn.approvalPolicy, { resume: true });
      if (!permissionProfile) {
        logCodingAgentWarning("pi provider refused unsupported sandbox mode", new Error(`unsupported sandbox mode: ${turn.sandboxMode ?? "unset"}`));
        return { events: [], outcome: "failed" as const, resumeState };
      }
      const parsed = parseResumeState(resumeState.conversationId);
      if (!parsed) {
        logCodingAgentWarning("pi provider resume state invalid", new Error("resume state mismatch"));
        return { events: [], outcome: "failed" as const, resumeState };
      }
      let cwd = parsed.cwd;
      if (!cwd) {
        try {
          cwd = thread.projectId ? await resolveProjectPath(thread.projectId) : homePath;
        } catch (err: unknown) {
          logCodingAgentWarning("pi provider workspace resolution failed", err);
          cwd = null;
        }
      }
      if (!cwd) {
        return { events: [], outcome: "failed" as const, resumeState };
      }
      let prompt: string;
      try {
        prompt = piPromptWithReferences(turn.message, turn.attachments, {
          homePath,
          executionRoot: cwd,
        });
      } catch (err: unknown) {
        logCodingAgentWarning("pi provider prompt construction failed", err);
        return { events: [], outcome: "failed" as const, resumeState };
      }
      const run = await runPi({
        threadId: thread.id,
        permissionProfile,
        scope: turn.turnId,
        prompt,
        cwd,
        sessionId: parsed.sessionId,
        model: turn.model,
        signal,
        now,
        nextEventId,
        publishEvents,
      });
      const conversationId = packResumeState(run.sessionId, cwd);
      return {
        events: [...run.events, ...(run.previewTruncated ? codingPreviewOmissionNotice({ threadId: thread.id, scope: turn.turnId, now, nextEventId }) : [])],
        outcome: run.outcome,
        resumeState: conversationId ? { conversationId } : resumeState,
      };
    },

    async abortThread({ thread, now, nextEventId }) {
      const active = activeProcesses.get(thread.id);
      if (active) {
        try {
          active.abort();
        } catch (err: unknown) {
          logCodingAgentWarning("pi provider abort kill failed", err);
        }
      }
      return [
        statusEvent({ threadId: thread.id, status: "aborted", now, nextEventId }),
        completedEvent({ threadId: thread.id, outcome: "aborted", now, nextEventId }),
      ];
    },

    async steerTurn({ thread, message }) {
      const active = activeProcesses.get(thread.id);
      if (!active) throw new Error("Pi active Run unavailable");
      active.steer(message);
    },

    async submitApproval({ thread, approvalId, request }) {
      const active = activeProcesses.get(thread.id);
      if (!active) throw new Error("Pi approval unavailable");
      active.submitApproval(approvalId, request);
      // The thread store records the owner's decision once Pi has it.
      return [];
    },

    deferInput({ thread, inputRequestId }) {
      const active = activeProcesses.get(thread.id);
      if (!active) throw new Error("Pi active Run unavailable");
      active.deferInput(inputRequestId);
    },
    submitInput({ thread, inputRequestId, request }) {
      const active = activeProcesses.get(thread.id);
      if (!active) throw new Error("Pi active Run unavailable");
      return active.submitInput(inputRequestId, request);
    },
  };
}
