import { CORE_MCP_RENEW_INTERVAL_MS } from "./core-mcp-session-grants.js";
import { createCodingOutputBuffer } from "./coding-output-buffer.js";
import { codingPreviewOmissionNotice, createCodingPreviewPublisher, fitCodingPreviewEvents } from "./coding-preview-publisher.js";
import { CODING_PREPARATION_TIMEOUT_MS, explicitCodingRunTimeout, remainingCodingRunTimeout } from "./coding-run-lifetime.js";
import { createOpenCodeServerProcess } from "./opencode-server-process.js";
import { openCodeApprovalEvents, openCodePermissionProfile, type OpenCodePermissionProfile } from "./opencode-permissions.js";
import { execFile } from "node:child_process";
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
  type CreateAgentThreadRequest,
  type SafeSetupAction,
  type UserInputAnswerRequest,
  OPENCODE_TERMINAL_SIGN_IN,
} from "@matrix-os/contracts";
import { createProjectManager } from "../project-manager.js";
import { createWorktreeManager } from "../worktree-manager.js";
import {
  safeDisplayPath,
  safeToolActivity,
} from "../chat/safe-activity-projection.js";
import { logCodingAgentWarning } from "./diagnostics.js";
import type {
  CodingHarnessCredentialLaunch,
  CodingHarnessCredentialResolver,
} from "./harness-credentials.js";
import {
  buildPiChildEnvironment,
  resolveOpenCodeCommand,
} from "./pi-process-environment.js";
import { prepareOpenCodeRunEnvironment } from "./managed-harness-process-config.js";
import type {
  CodingAgentProviderAdapter,
  CodingAgentProviderEventBatch,
  CodingAgentProviderEventPublisher,
} from "./provider-adapter.js";
import { hasNativeHarnessAuth } from "./native-harness-auth.js";
import { openCodeExecutablePresent, openCodeOwnerDisabled } from "../ai-providers/opencode-discovery-policy.js";

const DEFAULT_KILL_GRACE_MS = 2_000;
const PROBE_TIMEOUT_MS = 5_000;
const MAX_ACTIVE_PROCESSES = 100;
const MAX_EVENTS = 480;
const MAX_SEEN_PARTS = 512;
const MAX_TEXT_CHARS = 24_000;
const MAX_EVENT_TEXT_CHARS = 3_500;
const MAX_STDOUT_BUFFER_BYTES = 1024 * 1024;
const MAX_PROMPT_BYTES = 128 * 1024;
const OpenCodeResumeStateSchema = z.object({
  s: z.string().min(1).max(512).regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,511}$/),
  c: z.string().min(1).max(400).startsWith("/"),
}).strict();

interface SpawnOptions { cwd: string; env: Record<string, string>; stdio?: readonly ["ignore", "pipe", "pipe", "pipe"]; permissionProfile?: OpenCodePermissionProfile }
type ApprovalDecision = Pick<ApprovalDecisionRequest, "decision" | "correlationId">;
export interface OpenCodeProcess {
  stdio?: ReadonlyArray<unknown>;
  stdout: {
    on(event: "data", listener: (chunk: Buffer) => void): void;
    once(event: "end" | "close", listener: () => void): void;
  };
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): void };
  once(event: "exit", listener: (code: number | null) => void): void;
  once(event: "error", listener: (error: Error) => void): void;
  kill(signal: NodeJS.Signals): void;
  submitInput?(requestId: string, input: UserInputAnswerRequest): Promise<void>;
  deferInput?(requestId: string): Promise<void>;
  submitApproval?(approvalId: string, request: ApprovalDecision): Promise<void>;
}
export type OpenCodeSpawnFn = (command: string, args: string[], options: SpawnOptions) => OpenCodeProcess;
type RunCommand = (
  command: string,
  args: string[],
  options: { cwd: string; timeout: number; env?: Record<string, string> },
) => Promise<{ stdout: string; stderr: string }>;

export interface OpenCodeCodingAgentProviderOptions {
  homePath: string;
  providerId?: string;
  command?: string;
  env?: Record<string, string>;
  spawnFn?: OpenCodeSpawnFn;
  runCommand?: RunCommand;
  resolveCredentialLaunch: CodingHarnessCredentialResolver;
  resolveProjectPath?: (projectSlug: string) => Promise<string | null>;
  resolveWorktreePath?: (projectSlug: string, worktreeId: string) => Promise<string | null>;
  /** Optional trusted caller timebox; omitted for ordinary owner turns. */
  runTimeoutMs?: number;
  killGraceMs?: number;
  /**
   * Spec 2691: issues a run-scoped Matrix Core MCP capability for one OpenCode
   * process. Null means the run starts without Core tools (never a machine bearer).
   */
  issueMatrixCoreMcp?: (input: { runId: string; sandboxMode: NonNullable<CreateAgentThreadRequest["sandboxMode"]> }) =>
    { token: string; scope: "call" | "discovery"; revoke(): void; renew?(): boolean } | null;
}

const execFileAsync = promisify(execFile);
const defaultSpawn: OpenCodeSpawnFn = createOpenCodeServerProcess;
const defaultRunCommand: RunCommand = async (command, args, options) => {
  const result = await execFileAsync(command, args, {
    ...options,
    encoding: "utf-8",
    maxBuffer: 1024 * 1024,
  });
  return { stdout: result.stdout, stderr: result.stderr };
};

function safeId(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 128);
  return /^[A-Za-z0-9]/.test(cleaned) && !cleaned.includes("..") ? cleaned : fallback;
}

function safeToolName(value: unknown): string {
  if (typeof value !== "string") return "tool";
  const cleaned = value.replace(/[^A-Za-z0-9 _-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned || "tool";
}

function chunkDisplayText(text: string): string[] {
  const bounded = text.slice(0, MAX_TEXT_CHARS);
  const chunks: string[] = [];
  for (let index = 0; index < bounded.length; index += MAX_EVENT_TEXT_CHARS) {
    const chunk = bounded.slice(index, index + MAX_EVENT_TEXT_CHARS);
    if (chunk.length > 0) chunks.push(chunk);
  }
  return chunks;
}

function promptWithReferences(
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
  const prompt = references.length > 0 ? `${message}\n\nContext references:\n${references.join("\n")}` : message;
  if (Buffer.byteLength(prompt, "utf-8") > MAX_PROMPT_BYTES) throw new Error("OpenCode prompt is too large");
  return prompt;
}

function promptArg(prompt: string): string {
  // The installed OpenCode CLI treats `-- <message>` as an empty variadic
  // message and crashes before a run starts. Keep the prompt as the final
  // positional argument; a leading space prevents option/file-like text from
  // being interpreted by the CLI while preserving its meaning for the model.
  return prompt.startsWith("-") || prompt.startsWith("@") ? ` ${prompt}` : prompt;
}

function modelSlug(reference: string | undefined): string | undefined {
  if (!reference || reference === "provider-default") return undefined;
  const separator = reference.indexOf(":");
  return separator > 0 ? `${reference.slice(0, separator)}/${reference.slice(separator + 1)}` : reference;
}

function readOnlyConfig(baseUrl: string | undefined): string {
  // Portable credentials use the Anthropic SDK's origin/prefix convention.
  // OpenCode's AI SDK appends /messages, so its baseURL must include /v1.
  const prefix = baseUrl?.replace(/\/+$/, "");
  const apiBaseUrl = prefix && (prefix.endsWith("/v1") ? prefix : `${prefix}/v1`);
  return JSON.stringify({
    // Canonical Chat already limits OpenCode to non-mutating tools. Disabling
    // snapshots avoids indexing the owner's entire Matrix HOME (which may
    // contain nested repositories and transient lock files) before each turn.
    snapshot: false,
    permission: {
      "*": "deny",
      read: "allow",
      glob: "allow",
      grep: "allow",
      list: "allow",
      question: "allow",
    },
    ...(apiBaseUrl ? { provider: { anthropic: { options: { baseURL: apiBaseUrl } } } } : {}),
  });
}

function childEnvironment(
  base: Record<string, string> | undefined,
  credentialEnv: Record<string, string>,
  homePath: string,
  coreMcp?: { token: string; scope: "call" | "discovery" },
): Record<string, string> {
  return prepareOpenCodeRunEnvironment({
    homePath,
    baseEnvironment: base,
    credentials: credentialEnv,
    ...(coreMcp ? { coreMcp: { token: coreMcp.token, scope: coreMcp.scope } } : {}),
  });
}

type CredentialResolution =
  | { kind: "resolved"; launch: CodingHarnessCredentialLaunch }
  | { kind: "aborted" }
  | { kind: "timed_out" }
  | { kind: "failed"; error: unknown };

function interruptedCredentialResolution(signal: AbortSignal | undefined): CredentialResolution {
  const reason = signal?.reason;
  return typeof reason === "object" && reason !== null && "name" in reason
      && reason.name === "TimeoutError"
    ? { kind: "timed_out" }
    : { kind: "aborted" };
}

async function resolveCredentialsWithinRun(input: {
  resolver: CodingHarnessCredentialResolver;
  signal?: AbortSignal;
  timeoutMs: number;
}): Promise<CredentialResolution> {
  return await new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => finish(interruptedCredentialResolution(input.signal));
    const finish = (result: CredentialResolution) => {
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
      pending = input.resolver(input.signal);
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

function eventBase(threadId: string, now: () => Date, nextEventId: () => string) {
  return { eventId: nextEventId(), threadId, occurredAt: now().toISOString() };
}

const MAX_TOOL_TIME_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_TOOL_CLOCK_SKEW_MS = 5_000;

/**
 * OpenCode reports a tool once it finished, with `state.time` {start, end} in epoch ms. Use them so Chat can show
 * how long the step took; anything that cannot be this run's tool (not numbers, reversed, from the future, more
 * than a day old) falls back to the receipt time.
 */
function openCodeToolTimes(state: Record<string, unknown>, now: () => Date): { started: () => Date; ended: () => Date } {
  const time = state.time && typeof state.time === "object" ? state.time as Record<string, unknown> : {};
  const { start, end } = time;
  const nowMs = now().getTime();
  if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end)
    || start > end || end > nowMs + MAX_TOOL_CLOCK_SKEW_MS || start < nowMs - MAX_TOOL_TIME_AGE_MS) {
    return { started: now, ended: now };
  }
  return { started: () => new Date(start), ended: () => new Date(end) };
}

function statusEvent(
  threadId: string,
  status: "running" | "completed" | "aborted",
  now: () => Date,
  nextEventId: () => string,
): AgentThreadEvent {
  return AgentThreadEventSchema.parse({ ...eventBase(threadId, now, nextEventId), type: "thread.status", status });
}

function completedEvent(
  threadId: string,
  outcome: "completed" | "failed" | "aborted",
  now: () => Date,
  nextEventId: () => string,
): AgentThreadEvent {
  return AgentThreadEventSchema.parse({ ...eventBase(threadId, now, nextEventId), type: "thread.completed", outcome });
}

function failureEvent(threadId: string, code: string, safeMessage: string, now: () => Date, nextEventId: () => string) {
  return AgentThreadEventSchema.parse({
    ...eventBase(threadId, now, nextEventId),
    type: "thread.error",
    error: { code, safeMessage, retryable: code !== "sandbox_unavailable", recoveryActions: code === "sandbox_unavailable" ? [] : ["retry"] },
  });
}

function terminalEvents(
  threadId: string,
  outcome: "completed" | "failed" | "aborted",
  now: () => Date,
  nextEventId: () => string,
): AgentThreadEvent[] {
  if (outcome === "failed") {
    return [failureEvent(threadId, "provider_run_failed", "Agent run could not continue. Try again.", now, nextEventId), completedEvent(threadId, outcome, now, nextEventId)];
  }
  return [statusEvent(threadId, outcome === "completed" ? "completed" : "aborted", now, nextEventId), completedEvent(threadId, outcome, now, nextEventId)];
}

function collectLine(input: {
  line: string;
  threadId: string;
  scope: string;
  now: () => Date;
  nextEventId: () => string;
  events: AgentThreadEvent[];
  seenParts: Set<string>;
  homePath: string;
  executionRoot: string;
}): { sessionId?: string; failed?: boolean; previewTruncated?: boolean } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.line);
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) {
      logCodingAgentWarning("OpenCode event parse failed", error);
    }
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const sessionId = typeof record.sessionID === "string" && OpenCodeResumeStateSchema.shape.s.safeParse(record.sessionID).success
    ? record.sessionID
    : undefined;
  if (record.type === "error") return { sessionId, failed: true };
  if (record.type === "matrix.approval.requested" || record.type === "matrix.approval.resolved") {
    const combined = [...input.events, ...openCodeApprovalEvents(record, input)];
    const retained = fitCodingPreviewEvents(combined, MAX_EVENTS);
    input.events.splice(0, input.events.length, ...retained);
    return { sessionId, previewTruncated: retained.length !== combined.length };
  }
  if (record.type === "matrix.input.requested" || record.type === "matrix.input.resolved") {
    const event = AgentThreadEventSchema.parse({
      ...eventBase(input.threadId, input.now, input.nextEventId),
      ...(record.type === "matrix.input.requested" ? {
        type: "user_input.requested",
        request: { requestId: record.requestId, threadId: input.threadId, correlationId: record.correlationId,
          title: "Input needed", safeDescription: "Answer the questions to continue.", questions: record.questions },
      } : { type: "user_input.answered", requestId: record.requestId, correlationId: record.correlationId, reason: record.reason }),
    });
    const combined = [...input.events, event];
    const retained = fitCodingPreviewEvents(combined, MAX_EVENTS);
    input.events.splice(0, input.events.length, ...retained);
    return { sessionId, previewTruncated: retained.length !== combined.length };
  }
  const part = record.part;
  if (!part || typeof part !== "object") return { sessionId };
  const value = part as Record<string, unknown>;
  const supportedText = record.type === "text" && value.type === "text";
  const supportedTool = record.type === "tool_use" && value.type === "tool";
  if (!supportedText && !supportedTool) return { sessionId };
  const partId = safeId(value.id, `part_${input.scope}_${input.seenParts.size + 1}`);
  if (input.seenParts.has(partId)) return { sessionId };
  if (input.seenParts.size >= MAX_SEEN_PARTS) return { sessionId, previewTruncated: true };
  const textChunks = supportedText && typeof value.text === "string" && value.text.trim()
    ? chunkDisplayText(value.text)
    : [];
  const eventCount = supportedTool ? 3 : textChunks.length > 0 ? textChunks.length + 1 : 0;
  if (input.events.length + eventCount > MAX_EVENTS) return { sessionId, previewTruncated: true };
  input.seenParts.add(partId);
  if (textChunks.length > 0) {
    const messageId = `msg_${partId}`;
    input.events.push(
      ...textChunks.map((delta) => AgentThreadEventSchema.parse({
        ...eventBase(input.threadId, input.now, input.nextEventId),
        type: "assistant.text.delta",
        messageId,
        delta,
      })),
      AgentThreadEventSchema.parse({ ...eventBase(input.threadId, input.now, input.nextEventId), type: "assistant.text.completed", messageId }),
    );
  }
  if (supportedTool) {
    const toolCallId = safeId(value.callID, `tool_${partId}`);
    const name = safeToolName(value.tool);
    const state = value.state && typeof value.state === "object" ? value.state as Record<string, unknown> : {};
    const args = state.input ?? value.input ?? value.args;
    const activity = safeToolActivity(name, args, {
      homePath: input.homePath,
      executionRoot: input.executionRoot,
    });
    const rawOutput = state.status === "completed" && typeof state.output === "string"
      ? state.output
      : state.status === "error" && typeof state.error === "string"
        ? "The tool could not complete."
        : "Tool finished.";
    const output = rawOutput.slice(0, MAX_EVENT_TEXT_CHARS);
    const times = openCodeToolTimes(state, input.now);
    input.events.push(
      AgentThreadEventSchema.parse({
        ...eventBase(input.threadId, times.started, input.nextEventId),
        type: "tool.started",
        toolCallId,
        ...activity,
      }),
      AgentThreadEventSchema.parse({
        ...eventBase(input.threadId, times.ended, input.nextEventId),
        type: "tool.output",
        toolCallId,
        text: output,
        ...(rawOutput.length > output.length ? { truncated: true } : {}),
      }),
      AgentThreadEventSchema.parse({ ...eventBase(input.threadId, times.ended, input.nextEventId), type: "tool.completed", toolCallId, outcome: state.status === "error" ? "failed" : "success" }),
    );
  }
  return { sessionId };
}

export function createOpenCodeCodingAgentProvider(
  options: OpenCodeCodingAgentProviderOptions,
): CodingAgentProviderAdapter {
  const providerId = ProviderIdSchema.parse(options.providerId ?? "opencode");
  const command = resolveOpenCodeCommand(options.command, options.env);
  const spawnFn = options.spawnFn ?? defaultSpawn;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const runTimeoutMs = explicitCodingRunTimeout(options.runTimeoutMs);
  const killGraceMs = Math.max(1, Math.min(options.killGraceMs ?? DEFAULT_KILL_GRACE_MS, 10_000));
  const active = new Map<string, {
    abort: () => void;
    evict: () => void;
    steer: (message: string) => void;
    submitInput: (requestId: string, request: UserInputAnswerRequest) => Promise<void>;
    deferInput: (requestId: string) => Promise<void>;
    submitApproval: (approvalId: string, request: ApprovalDecision) => Promise<void>;
  }>();
  const resolveProjectPath = options.resolveProjectPath ?? (async (slug: string) => {
    const result = await createProjectManager({ homePath: options.homePath }).getProject(slug);
    return result.ok ? result.project.localPath : null;
  });
  const resolveWorktreePath = options.resolveWorktreePath ?? (async (slug: string, id: string) => {
    const result = await createWorktreeManager({ homePath: options.homePath }).listWorktrees(slug);
    return result.ok ? result.worktrees.find((candidate) => candidate.id === id)?.path ?? null : null;
  });

  async function execute(input: {
    threadId: string;
    scope: string;
    permissionProfile: OpenCodePermissionProfile;
    prompt: string;
    cwd: string;
    model?: string;
    sessionId?: string;
    signal?: AbortSignal;
    now: () => Date;
    nextEventId: () => string;
    publishEvents?: CodingAgentProviderEventPublisher;
  }): Promise<{ events: AgentThreadEvent[]; outcome: "completed" | "failed" | "aborted"; sessionId?: string; previewTruncated?: boolean }> {
    const runDeadline = runTimeoutMs === undefined ? undefined : Date.now() + runTimeoutMs;
    const credentialResolution = await resolveCredentialsWithinRun({
      resolver: options.resolveCredentialLaunch,
      signal: input.signal,
      timeoutMs: runTimeoutMs ?? CODING_PREPARATION_TIMEOUT_MS,
    });
    if (credentialResolution.kind === "aborted") return { events: [], outcome: "aborted" };
    if (credentialResolution.kind === "timed_out") return { events: [], outcome: "failed" };
    if (credentialResolution.kind === "failed") {
      if (input.signal?.aborted) return { events: [], outcome: "aborted" };
      logCodingAgentWarning("OpenCode credential resolution failed", credentialResolution.error);
      return { events: [], outcome: "failed" };
    }
    const launch = credentialResolution.launch;
    // Supplying a title prevents OpenCode from dispatching a separate title
    // model before the selected run. That auxiliary request can hang or reject
    // Codex subscription models even though the requested model is healthy.
    const args = ["run", "--format", "json", "--pure", "--title", "Matrix Chat"];
    const selectedModel = modelSlug(input.model);
    if (selectedModel) args.push("--model", selectedModel);
    if (input.sessionId) args.push("--session", input.sessionId);
    args.push(promptArg(input.prompt));
    let coreMcp: ReturnType<NonNullable<typeof options.issueMatrixCoreMcp>> = null;
    let env: Record<string, string>;
    try {
      // Supervised approvals gate shell, edit and web fetch only, not Core tool
      // calls, so every OpenCode run keeps the discovery-only Core grant.
      coreMcp = options.issueMatrixCoreMcp?.({ runId: input.scope, sandboxMode: "read_only" }) ?? null;
      env = childEnvironment(options.env, launch.env, options.homePath, coreMcp ?? undefined);
    } catch (error: unknown) {
      coreMcp?.revoke();
      logCodingAgentWarning("OpenCode Matrix Core MCP launch failed", error);
      return { events: [], outcome: "failed" };
    }
    const timeoutMs = remainingCodingRunTimeout(runDeadline, launch.maxRunMs);
    // Owner runs have no time limit, so the bearer is renewed for as long as the process lives.
    const coreMcpRenewal = coreMcp?.renew ? setInterval(() => {
      if (coreMcp?.renew?.()) return;
      clearInterval(coreMcpRenewal);
      logCodingAgentWarning("OpenCode Matrix Core MCP renewal failed", new Error("capability is no longer live"));
    }, CORE_MCP_RENEW_INTERVAL_MS) : undefined;
    coreMcpRenewal?.unref();
    try {
    return await new Promise((resolve) => {
      let child: OpenCodeProcess;
      try { child = spawnFn(command, args, { cwd: input.cwd, env, permissionProfile: input.permissionProfile }); } catch (error: unknown) {
        logCodingAgentWarning("OpenCode spawn failed", error);
        resolve({ events: [], outcome: "failed" });
        return;
      }
      let settled = false;
      let terminationReason: "user_abort" | "timeout" | "failure" | "steer" | undefined;
      let steerPrompt: string | undefined;
      let failed = false;
      let previewTruncated = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let drainTimer: ReturnType<typeof setTimeout> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let exitObserved = false;
      let exitCode: number | null = null;
      let stdoutDrained = false;
      let sessionId = input.sessionId;
      const outputBuffer = createCodingOutputBuffer(MAX_STDOUT_BUFFER_BYTES);
      let stderrText = "";
      const publisher = input.publishEvents ? createCodingPreviewPublisher(input.publishEvents, MAX_EVENTS, {
        signal: input.signal,
        onFailure: error => { logCodingAgentWarning("OpenCode event publish failed", error); stop("failure"); },
      }) : undefined;
      let publishedSessionId = input.sessionId;
      const events: AgentThreadEvent[] = [];
      const seenParts = new Set<string>();

      function queueBatch(batch: CodingAgentProviderEventBatch): void {
        publisher?.queue(batch);
      }

      function queueEvents(pending: AgentThreadEvent[]): void {
        if (pending.length === 0) return;
        queueBatch({ events: pending });
      }

      function drainEvents(): void {
        if (input.publishEvents) queueEvents(events.splice(0, events.length));
      }
      const stop = (reason: NonNullable<typeof terminationReason>) => {
        if (terminationReason) return;
        if (settled) {
          if (reason === "user_abort") { terminationReason = reason; publisher?.abort(); }
          return;
        }
        terminationReason = reason;
        if (reason !== "steer") publisher?.abort();
        if (timer) clearTimeout(timer);
        try { child.kill("SIGTERM"); } catch (error: unknown) { logCodingAgentWarning("OpenCode termination failed", error); }
        killTimer = setTimeout(() => {
          if (settled) return;
          try { child.kill("SIGKILL"); } catch (error: unknown) { logCodingAgentWarning("OpenCode forced termination failed", error); }
          finish(null);
        }, killGraceMs);
        killTimer.unref?.();
      };
      const tracked = {
        deferInput: async (requestId: string) => {
          if (!child.deferInput || settled || terminationReason) throw new Error("OpenCode input unavailable");
          await child.deferInput(requestId);
        },
        submitInput: async (requestId: string, request: UserInputAnswerRequest) => {
          if (!child.submitInput || settled || terminationReason) throw new Error("OpenCode input unavailable");
          await child.submitInput(requestId, request);
        },
        submitApproval: async (approvalId: string, request: ApprovalDecision) => {
          if (!child.submitApproval || settled || terminationReason) throw new Error("OpenCode approval unavailable");
          await child.submitApproval(approvalId, request);
        },
        abort: () => stop("user_abort"),
        evict: () => stop("failure"),
        steer: (message: string) => {
          if (!sessionId) throw new Error("OpenCode Run state unavailable");
          steerPrompt = message;
          stop("steer");
        },
      };
      while (active.size >= MAX_ACTIVE_PROCESSES) {
        const oldest = active.keys().next().value as string | undefined;
        if (!oldest) break;
        active.get(oldest)?.evict();
        active.delete(oldest);
      }
      active.set(input.threadId, tracked);
      timer = timeoutMs === undefined ? undefined : setTimeout(() => {
        stop("timeout");
      }, timeoutMs);
      timer?.unref?.();
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        if (drainTimer) clearTimeout(drainTimer);
        try {
          const tail = terminationReason || failed ? "" : outputBuffer.finish().trim();
          if (tail && !terminationReason && !failed) feed(tail);
        } catch (error: unknown) {
          failed = true;
          logCodingAgentWarning("OpenCode final output normalization failed", error);
        }
        const result = {
          events,
          previewTruncated: previewTruncated || publisher?.truncated,
          outcome: terminationReason === "user_abort"
            ? "aborted"
            : failed || publisher?.failure !== undefined || terminationReason === "timeout" || terminationReason === "failure" || code !== 0
              ? "failed"
              : "completed",
          ...(sessionId ? { sessionId } : {}),
        } as const;
        if (result.outcome === "failed" && stderrText.trim()) {
          logCodingAgentWarning(
            "OpenCode run failed",
            new Error(`exit=${code} stderr=${stderrText.slice(0, 512)}`),
          );
        }
        void (publisher?.finished() ?? Promise.resolve()).then(async () => {
          input.signal?.removeEventListener("abort", tracked.abort);
          if (active.get(input.threadId) === tracked) active.delete(input.threadId);
          if (terminationReason === "user_abort") { resolve({ ...result, outcome: "aborted" }); return; }
          if (publisher?.failure !== undefined) {
            logCodingAgentWarning("OpenCode event publish failed", publisher.failure);
            resolve({ ...result, events: [], outcome: "failed" });
            return;
          }
          if (terminationReason === "steer" && steerPrompt && sessionId) {
            try {
              const continued = await execute({ ...input, prompt: steerPrompt, sessionId });
              const combined = [...result.events, ...continued.events];
              const retained = fitCodingPreviewEvents(combined, MAX_EVENTS);
              resolve({ ...continued, events: retained, previewTruncated: result.previewTruncated || continued.previewTruncated || retained.length !== combined.length });
            } catch (error: unknown) {
              logCodingAgentWarning("OpenCode continuation failed", error);
              resolve({ ...result, events: [], outcome: "failed" });
            }
            return;
          }
          resolve(result);
        });
      };
      const feed = (line: string) => {
        const result = collectLine({
          line,
          threadId: input.threadId,
          scope: input.scope,
          now: input.now,
          nextEventId: input.nextEventId,
          events,
          seenParts,
          homePath: options.homePath,
          executionRoot: input.cwd,
        });
        sessionId = result.sessionId ?? sessionId;
        if (sessionId && sessionId !== publishedSessionId) {
          publishedSessionId = sessionId;
          queueBatch({
            events: [],
            resumeState: {
              conversationId: JSON.stringify(OpenCodeResumeStateSchema.parse({ s: sessionId, c: input.cwd })),
            },
          });
        }
        failed ||= result.failed === true;
        drainEvents();
        previewTruncated ||= result.previewTruncated === true;
      };
      child.stdout.on("data", (chunk) => {
        if (settled || terminationReason) return;
        try {
          outputBuffer.push(chunk, line => {
            if (terminationReason || settled) return false;
            feed(line);
          });
        } catch (error: unknown) {
          failed = true;
          logCodingAgentWarning("OpenCode output normalization failed", error);
          stop("failure");
        }
      });
      const onStdoutDrained = () => {
        if (stdoutDrained || settled) return;
        stdoutDrained = true;
        if (exitObserved) finish(exitCode);
      };
      const onExit = (code: number | null) => {
        if (settled || exitObserved) return;
        exitObserved = true;
        exitCode = code;
        if (terminationReason || failed || stdoutDrained) {
          finish(code);
          return;
        }
        if (timer) clearTimeout(timer);
        drainTimer = setTimeout(() => {
          if (settled) return;
          failed = true;
          finish(code);
        }, killGraceMs);
        drainTimer.unref?.();
      };
      child.stdout.once("end", onStdoutDrained);
      child.stdout.once("close", onStdoutDrained);
      child.stderr.on("data", (chunk) => {
        if (stderrText.length >= 8_192) return;
        stderrText += chunk.toString("utf-8").slice(0, 8_192 - stderrText.length);
      });
      child.once("error", (error) => { logCodingAgentWarning("OpenCode process failed", error); failed = true; finish(-1); });
      child.once("exit", onExit);
      if (input.signal?.aborted) tracked.abort();
      else input.signal?.addEventListener("abort", tracked.abort, { once: true });
    });
    } finally {
      // The capability lives exactly as long as this OpenCode process.
      if (coreMcpRenewal) clearInterval(coreMcpRenewal);
      coreMcp?.revoke();
    }
  }

  async function cwdFor(projectId?: string, worktreeId?: string): Promise<string | null> {
    if (projectId && worktreeId) return resolveWorktreePath(projectId, worktreeId);
    if (projectId) return resolveProjectPath(projectId);
    return options.homePath;
  }

  function parseResume(raw: string) {
    try {
      return OpenCodeResumeStateSchema.parse(JSON.parse(raw));
    } catch (error: unknown) {
      if (!(error instanceof SyntaxError || error instanceof z.ZodError)) {
        logCodingAgentWarning("OpenCode resume parse failed", error);
      }
      return null;
    }
  }

  function setupActions(): SafeSetupAction[] {
    return SafeSetupActionSchema.array().parse([{
      id: "opencode_install", kind: "foreground_terminal", label: "Install OpenCode",
      command: "sh -lc 'export MATRIX_NODE_PREFIX=\"${MATRIX_NODE_PREFIX:-/opt/matrix/runtime/node}\"; export PATH=\"$MATRIX_NODE_PREFIX/bin:$PATH\"; npm install -g --prefix \"$MATRIX_NODE_PREFIX\" opencode-ai@latest'",
    }, {
      id: "opencode_connect", kind: "foreground_terminal", label: "Connect OpenCode",
      command: OPENCODE_TERMINAL_SIGN_IN.command,
    }]);
  }

  return {
    providerId,
    initialRunExecution: "background",
    async getSummary({ now }) {
      let installed = false;
      try {
        const env = buildPiChildEnvironment({ ...options.env, HOME: options.homePath });
        if (await openCodeOwnerDisabled(options.homePath)) {
          installed = await openCodeExecutablePresent(command, env.PATH ?? process.env.PATH ?? "");
        } else {
          await runCommand(command, ["--version"], { cwd: options.homePath, timeout: PROBE_TIMEOUT_MS, env });
          installed = true;
        }
      }
      catch (error: unknown) { logCodingAgentWarning("OpenCode binary probe failed", error); }
      const authenticated = installed && await hasNativeHarnessAuth(options.homePath, "opencode");
      return AgentProviderSummarySchema.parse({
        id: providerId, displayName: "OpenCode", kind: "opencode",
        availability: authenticated ? "available" : installed ? "auth_required" : "unavailable",
        installStatus: installed ? "installed" : "missing",
        authStatus: authenticated ? "authenticated" : "unknown",
        supportedModes: ["default"], defaultMode: "default", setupActions: [], lastCheckedAt: now().toISOString(),
      });
    },
    async healthCheck({ now, principal, signal }) { return { ok: (await this.getSummary!({ now, principal, signal })).installStatus === "installed" }; },
    buildSetupAction: setupActions,
    async startThread({ thread, request, signal, now, nextEventId, publishEvents }) {
      const permissionProfile = openCodePermissionProfile(request.sandboxMode, request.approvalPolicy);
      if (!permissionProfile) {
        return { events: [failureEvent(thread.id, "sandbox_unavailable", "This agent can only run read-only or ask before changes on this computer.", now, nextEventId), completedEvent(thread.id, "failed", now, nextEventId)] };
      }
      let cwd: string | null = null;
      try { cwd = await cwdFor(request.projectId, request.worktreeId); } catch (error: unknown) { logCodingAgentWarning("OpenCode workspace resolution failed", error); }
      if (!cwd) return { events: terminalEvents(thread.id, "failed", now, nextEventId) };
      const prompt = promptWithReferences(request.prompt, request.attachments, {
        homePath: options.homePath,
        executionRoot: cwd,
      });
      const running = statusEvent(thread.id, "running", now, nextEventId);
      if (publishEvents) await publishEvents({ events: [running] });
      const run = await execute({
        threadId: thread.id,
        scope: thread.id,
        permissionProfile,
        prompt,
        cwd,
        model: request.model,
        signal,
        now,
        nextEventId,
        publishEvents,
      });
      const resume = run.sessionId ? JSON.stringify(OpenCodeResumeStateSchema.parse({ s: run.sessionId, c: cwd })) : undefined;
      return {
        events: [...(publishEvents ? [] : [running]), ...run.events,
          ...(run.previewTruncated ? codingPreviewOmissionNotice({ threadId: thread.id, scope: thread.id, now, nextEventId }) : []),
          ...terminalEvents(thread.id, run.outcome, now, nextEventId)],
        ...(resume ? { resumeState: { conversationId: resume } } : {}),
      };
    },
    async resumeTurn({ thread, turn, resumeState, signal, now, nextEventId, publishEvents }) {
      const permissionProfile = openCodePermissionProfile(turn.sandboxMode, turn.approvalPolicy);
      if (!permissionProfile) return { events: [], outcome: "failed", resumeState };
      const resume = parseResume(resumeState.conversationId);
      if (!resume) return { events: [], outcome: "failed", resumeState };
      const run = await execute({
        threadId: thread.id,
        scope: turn.turnId,
        permissionProfile,
        prompt: promptWithReferences(turn.message, turn.attachments, {
          homePath: options.homePath,
          executionRoot: resume.c,
        }),
        cwd: resume.c,
        model: turn.model,
        sessionId: resume.s,
        signal,
        now,
        nextEventId,
        publishEvents,
      });
      return { events: [...run.events, ...(run.previewTruncated ? codingPreviewOmissionNotice({ threadId: thread.id, scope: turn.turnId, now, nextEventId }) : [])], outcome: run.outcome, resumeState };
    },
    abortThread({ thread, now, nextEventId }) {
      active.get(thread.id)?.abort();
      return [statusEvent(thread.id, "aborted", now, nextEventId), completedEvent(thread.id, "aborted", now, nextEventId)];
    },
    async steerTurn({ thread, message }) {
      const running = active.get(thread.id);
      if (!running) throw new Error("OpenCode active Run unavailable");
      running.steer(message);
    },
    async submitApproval({ thread, approvalId, request }) {
      const running = active.get(thread.id);
      if (!running) throw new Error("OpenCode approval unavailable");
      await running.submitApproval(approvalId, request);
      // The thread store records the owner's decision once OpenCode has it.
      return [];
    },
    async deferInput({ thread, inputRequestId }) {
      const running = active.get(thread.id);
      if (!running) throw new Error("OpenCode input unavailable");
      await running.deferInput(inputRequestId);
    },
    async submitInput({ thread, inputRequestId, request }) {
      const running = active.get(thread.id);
      if (!running) throw new Error("OpenCode input unavailable");
      await running.submitInput(inputRequestId, request);
      return [];
    },
  };
}
