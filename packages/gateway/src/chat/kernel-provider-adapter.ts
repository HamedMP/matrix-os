import { isRetiredMatrixSdkInstance, matrixSdkRetirementError } from "./matrix-sdk-retirement.js";
import { randomUUID } from "node:crypto";
import {
  canonicalChatApprovalTitle,
  isKernelResultFailureText,
  type CanonicalChatApprovalDecision,
  type CanonicalOwnerScope,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { FactoryKernelBinding, KernelEvent, ProjectTaskKernelBinding, RequestApprovalFn } from "@matrix-os/kernel";
import type { Dispatcher } from "../dispatcher.js";
import { KernelCredentialAccessSourceIdSchema } from "../kernel-credentials.js";
import { KernelEffortSchema, KernelModelSchema } from "../kernel-settings.js";
import { createCanonicalCliEventQueue } from "./cli-process.js";
import {
  CanonicalProviderRunEventSchema,
  parseCanonicalProviderRunInput,
  type CanonicalChatProviderAdapter,
  type CanonicalProviderRunEvent,
  type CanonicalProviderRunInput,
} from "./provider-adapter.js";
import { sanitizeAssistantText } from "./safe-activity-projection.js";

const KernelChatStateSchema = z.object({
  sessionId: z.string().min(1).max(512).regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,511}$/),
}).strict();

export type KernelChatState = z.infer<typeof KernelChatStateSchema>;

function textEvents(text: string): CanonicalProviderRunEvent[] {
  const events: CanonicalProviderRunEvent[] = [];
  for (let index = 0; index < text.length; index += 4_000) {
    const delta = text.slice(index, index + 4_000);
    if (delta) events.push(CanonicalProviderRunEventSchema.parse({ type: "assistant.delta", delta }));
  }
  return events;
}

function selectedEffort(input: CanonicalProviderRunInput<KernelChatState>) {
  const value = input.selection.options?.find((option) => option.id === "effort")?.value;
  return typeof value === "string" ? KernelEffortSchema.parse(value) : undefined;
}

function selectedAccessSource(input: CanonicalProviderRunInput<KernelChatState>) {
  const prefix = "kernel_";
  if (!input.selection.instanceId.startsWith(prefix)) {
    throw new Error("Invalid kernel Provider instance");
  }
  return KernelCredentialAccessSourceIdSchema.parse(input.selection.instanceId.slice(prefix.length));
}

const KERNEL_APPROVAL_TIMEOUT_MS = 5 * 60_000;
const MAX_APPROVAL_RUNS = 128;
const MAX_PENDING_APPROVALS_PER_RUN = 16;
const IPC_TOOL_PREFIX = "mcp__matrix-os-ipc__";
const APPROVAL_TITLES: Record<string, string> = {
  document_accept_revisions: "Accept document revisions?",
  document_reject_revisions: "Reject document revisions?",
  sheet_accept_changes: "Accept sheet changes?",
  sheet_reject_changes: "Reject sheet changes?",
  call_service: "Allow integration action?",
  call_custom_mcp_tool: "Allow custom MCP tool?",
};

interface KernelApprovalRun {
  owner: CanonicalOwnerScope;
  chatId: string;
  /** Capped at MAX_PENDING_APPROVALS_PER_RUN; entries leave on decision, timeout, stop or run end. */
  pending: Map<string, (decision: CanonicalChatApprovalDecision) => void>;
}

function approvalTitle(toolName: string): string {
  const name = toolName.startsWith(IPC_TOOL_PREFIX) ? toolName.slice(IPC_TOOL_PREFIX.length) : toolName;
  return canonicalChatApprovalTitle(APPROVAL_TITLES[name] ?? "Allow this tool call?");
}

function approvalDescription(args: unknown, homePath: string | undefined): string | undefined {
  if (!homePath) return undefined;
  let text: string | undefined;
  try {
    text = JSON.stringify(args);
  } catch (error: unknown) {
    console.warn("[chat/kernel] Approval arguments not serializable:", error instanceof Error ? error.name : "UnknownError");
  }
  const safe = text ? sanitizeAssistantText(text, { homePath }).slice(0, 4_000) : "";
  return safe.trim() ? safe : undefined;
}

/** The board binding of a kernel run in a project (spec 2699 section 5); null keeps the run off the board. */
export type KernelProjectTaskBindings = (input: {
  owner: CanonicalProviderRunInput["owner"];
  chatId: string;
  projectSlug?: string;
}) => Promise<ProjectTaskKernelBinding | null>;

/** The factory designer binding of a kernel run on the main computer (spec 2730), tied to the canonical user turn a retry keeps (never the run); null keeps the factory tools off. */
export type KernelFactoryBindings = (input: {
  owner: CanonicalProviderRunInput["owner"];
  chatId: string; turnId: string;
}) => Promise<FactoryKernelBinding | null>;

export function createKernelChatProviderAdapter(options: {
  dispatcher: Pick<Dispatcher, "dispatch">;
  projectTasks?: KernelProjectTaskBindings;
  factory?: KernelFactoryBindings;
  /** Owner home, used only to keep private paths out of approval descriptions. */
  homePath?: string;
  approvalTimeoutMs?: number;
}): CanonicalChatProviderAdapter<KernelChatState> {
  if (!options.dispatcher) throw new Error("Kernel dispatcher is required");
  const approvalTimeoutMs = options.approvalTimeoutMs ?? KERNEL_APPROVAL_TIMEOUT_MS;
  // Live interactive runs that can show the owner an approval; capped, removed when the run ends.
  const approvalRuns = new Map<string, KernelApprovalRun>();

  async function* execute(
    inputValue: CanonicalProviderRunInput<KernelChatState>,
    resumeState?: KernelChatState,
  ): AsyncGenerator<CanonicalProviderRunEvent> {
    const input = parseCanonicalProviderRunInput(inputValue);
    if (input.interactionMode !== "default") throw new Error("Unsupported kernel interaction mode");
    if (input.permissionMode !== "full_access") throw new Error("Unsupported kernel permission mode");
    if (isRetiredMatrixSdkInstance(input.selection.instanceId)) {
      yield { type: "run.completed", outcome: "failed", error: matrixSdkRetirementError() };
      return;
    }
    const model = KernelModelSchema.parse(input.selection.model);
    const effort = selectedEffort(input);
    const accessSourceId = selectedAccessSource(input);
    const queue = createCanonicalCliEventQueue<CanonicalProviderRunEvent>();
    const controller = new AbortController();
    let activeTool: { id: string; label: string } | null = null;
    let toolSequence = 0;
    let terminal = false;
    const abort = () => controller.abort();
    if (input.signal.aborted) controller.abort();
    else input.signal.addEventListener("abort", abort, { once: true });

    const pushTerminal = (event: CanonicalProviderRunEvent) => {
      if (terminal) return;
      terminal = true;
      queue.push(CanonicalProviderRunEventSchema.parse(event));
    };

    // Owner approval for kernel-gated tools goes through the canonical Chat approval card.
    // Without a registered run (cap reached) the kernel gate keeps its default denial.
    const approvalRun: KernelApprovalRun | undefined = approvalRuns.has(input.runId) || approvalRuns.size >= MAX_APPROVAL_RUNS
      ? undefined
      : { owner: input.owner, chatId: input.chatId, pending: new Map() };
    if (approvalRun) approvalRuns.set(input.runId, approvalRun);
    const settleAllApprovals = () => {
      for (const settle of [...(approvalRun?.pending.values() ?? [])]) settle("cancel");
    };
    controller.signal.addEventListener("abort", settleAllApprovals, { once: true });
    const requestApproval: RequestApprovalFn = (toolName, args) => new Promise<boolean>((resolve) => {
      if (!approvalRun || terminal || controller.signal.aborted
        || approvalRun.pending.size >= MAX_PENDING_APPROVALS_PER_RUN) {
        resolve(false);
        return;
      }
      const approvalId = `kernel_approval_${randomUUID()}`;
      const settle = (decision: CanonicalChatApprovalDecision) => {
        if (approvalRun.pending.get(approvalId) !== settle) return;
        clearTimeout(timer);
        approvalRun.pending.delete(approvalId);
        if (!terminal) {
          queue.push(CanonicalProviderRunEventSchema.parse({ type: "approval.resolved", approvalId, decision }));
        }
        resolve(decision === "approve");
      };
      const timer = setTimeout(() => settle("cancel"), approvalTimeoutMs);
      timer.unref?.();
      approvalRun.pending.set(approvalId, settle);
      const safeDescription = approvalDescription(args, options.homePath);
      queue.push(CanonicalProviderRunEventSchema.parse({
        type: "approval.requested",
        approvalId,
        title: approvalTitle(toolName),
        risk: "high",
        allowedDecisions: ["approve", "decline"],
        ...(safeDescription ? { safeDescription } : {}),
      }));
    });

    const onEvent = (event: KernelEvent) => {
      if (terminal) return;
      if (event.type === "init") {
        queue.push(CanonicalProviderRunEventSchema.parse({
          type: "state.updated",
          state: { sessionId: event.sessionId },
        }));
      } else if (event.type === "text") {
        for (const textEvent of textEvents(event.text)) queue.push(textEvent);
      } else if (event.type === "tool_start") {
        activeTool = { id: `kernel_tool_${++toolSequence}`, label: event.tool };
        queue.push(CanonicalProviderRunEventSchema.parse({
          type: "tool.progress",
          toolCallId: activeTool.id,
          label: activeTool.label,
          status: "running",
        }));
      } else if (event.type === "tool_end" && activeTool) {
        queue.push(CanonicalProviderRunEventSchema.parse({
          type: "tool.progress",
          toolCallId: activeTool.id,
          label: activeTool.label,
          status: "completed",
        }));
        activeTool = null;
      } else if (event.type === "result") {
        const completionMetadata = {
          ...(event.data.provider ? { provider: event.data.provider } : {}),
          tokenUsage: {
            inputTokens: event.data.tokensIn,
            outputTokens: event.data.tokensOut,
          },
        };
        if ((event.data.errors?.length ?? 0) > 0 || isKernelResultFailureText(event.data.result)) {
          pushTerminal({
            type: "run.completed",
            outcome: "failed",
            ...completionMetadata,
            error: {
              code: "run_failed",
              safeMessage: "The selected provider could not complete this Run.",
              retryable: true,
              recoveryActions: ["retry"],
            },
          });
        } else {
          pushTerminal({ type: "run.completed", outcome: "completed", ...completionMetadata });
        }
      } else if (event.type === "aborted") {
        pushTerminal({ type: "run.completed", outcome: "aborted" });
      } else if (event.type === "refusal") {
        pushTerminal({
          type: "run.completed",
          outcome: "failed",
          error: {
            code: "model_unavailable",
            safeMessage: "The selected model could not complete this Run.",
            retryable: false,
            recoveryActions: ["select_provider"],
          },
        });
      }
    };

    const projectTasks = async (): Promise<ProjectTaskKernelBinding | undefined> => {
      if (!options.projectTasks || !input.projectSlug || input.sharedScopeId) return undefined;
      try {
        return await options.projectTasks({ owner: input.owner, chatId: input.chatId, projectSlug: input.projectSlug }) ?? undefined;
      } catch (error: unknown) {
        // The run still works; it only lacks the board tools.
        console.warn("[chat/kernel] project board binding unavailable:", error instanceof Error ? error.name : "UnknownError");
        return undefined;
      }
    };

    const factory = async (): Promise<FactoryKernelBinding | undefined> => {
      if (!options.factory || input.sharedScopeId) return undefined;
      try {
        return await options.factory({ owner: input.owner, chatId: input.chatId, turnId: input.turnId }) ?? undefined;
      } catch (error: unknown) {
        // The run still works; it only lacks the factory tools.
        console.warn("[chat/kernel] factory binding unavailable:", error instanceof Error ? error.name : "UnknownError");
        return undefined;
      }
    };

    void Promise.all([projectTasks(), factory()]).then(([projectTaskBinding, factoryBinding]) => options.dispatcher.dispatch(
      input.prompt,
      resumeState?.sessionId,
      onEvent,
      {
        senderId: input.owner.ownerId,
        chatId: input.chatId,
        suppressAiGeneration: true,
      },
      controller,
      {
        model,
        accessSourceId,
        ...(effort ? { effort } : {}),
        ...(input.executionRoot ? { workingDirectory: input.executionRoot } : {}),
        requestApproval,
        ...(projectTaskBinding ? { projectTasks: projectTaskBinding } : {}),
        ...(factoryBinding ? { factory: factoryBinding } : {}),
      },
    )).then(() => {
      if (!terminal) {
        pushTerminal(controller.signal.aborted
          ? { type: "run.completed", outcome: "aborted" }
          : { type: "run.completed", outcome: "completed" });
      }
      queue.finish();
    }).catch((error: unknown) => {
      console.warn(
        "[chat/kernel] Provider Run failed:",
        error instanceof Error ? error.name : "UnknownError",
      );
      pushTerminal(controller.signal.aborted
        ? { type: "run.completed", outcome: "aborted" }
        : {
            type: "run.completed",
            outcome: "failed",
            error: {
              code: "run_failed",
              safeMessage: "The selected provider could not complete this Run.",
              retryable: true,
              recoveryActions: ["retry"],
            },
          });
      queue.finish();
    }).finally(() => {
      input.signal.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", settleAllApprovals);
      settleAllApprovals();
      if (approvalRun && approvalRuns.get(input.runId) === approvalRun) approvalRuns.delete(input.runId);
    });

    yield* queue.values();
  }

  return {
    driverKind: "kernel",
    stateSchemaVersion: 1,
    parseState: (value) => KernelChatStateSchema.parse(value),
    serializeState: (value) => KernelChatStateSchema.parse(value),
    start: (input) => execute(input),
    resume: (input) => execute(input, KernelChatStateSchema.parse(input.resumeState)),
    async submitApproval(input) {
      const run = approvalRuns.get(input.runId);
      if (!run || run.chatId !== input.chatId
        || run.owner.type !== input.owner.type || run.owner.ownerId !== input.owner.ownerId) {
        throw new Error("Kernel approval Run unavailable");
      }
      const settle = run.pending.get(input.approvalId);
      if (!settle || (input.decision !== "approve" && input.decision !== "decline")) {
        throw new Error("Kernel approval decision unavailable");
      }
      settle(input.decision);
    },
  };
}
