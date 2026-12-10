import { createHash } from "node:crypto";
import { z } from "zod/v4";
import {
  SUPERVISED_TOOL_APPROVAL_TTL_MS,
  type AgentThreadEvent,
  type ApprovalDecisionRequest,
} from "@matrix-os/contracts";
import { logCodingAgentWarning } from "./diagnostics.js";
import {
  SUPERVISED_APPROVAL_DECISIONS,
  supervisedApprovalRequested,
  supervisedApprovalWithdrawn,
} from "./supervised-approval-events.js";

/**
 * Pi supervised approvals (spec 2783, "Pi supervised approvals").
 * Pi has no sandbox, so supervised runs load a Matrix-owned, default-deny `tool_call` gate.
 * Its `ctx.ui.confirm` reaches the gateway as an RPC `extension_ui_request`; the owner's
 * decision is answered `confirmed: true` (Allow once) or `false` (everything else).
 * Spike: studio-v2-swarm/handoff/ws5-pi-approvals-spike.md (Pi 1.6.0).
 */
export type PiPermissionProfile = "read_only" | "supervised";

export const PI_APPROVAL_DIALOG_TITLE = "matrix.tool_approval";
export const PI_READ_ONLY_TOOLS = ["read", "ask_user"] as const;
export const PI_SUPERVISED_TOOLS = [...PI_READ_ONLY_TOOLS, "bash", "edit", "write"] as const;

const GATED = {
  bash: { tool: "Bash", actionKind: "command" },
  edit: { tool: "Edit", actionKind: "file_change" },
  write: { tool: "Write", actionKind: "file_change" },
} as const;
const MAX_PENDING = 16;
const MAX_HANDLED = 128;
const MAX_SUBJECT_CHARS = 4_000;
// JSON escaping can grow the subject; the gate drops a subject that would not fit.
const MAX_MESSAGE_CHARS = 8_192;
// Pi blocks the call itself shortly after Matrix's own timeout if the gateway never answers.
const GATE_TIMEOUT_MS = SUPERVISED_TOOL_APPROVAL_TTL_MS + 30_000;

/**
 * Only read_only, or workspace_write with on_request approvals, can be enforced.
 * A resumed turn that carries no mode keeps the read-only behaviour it always had.
 */
export function piPermissionProfile(sandboxMode: string | undefined, approvalPolicy: string | undefined, options: { resume?: boolean } = {}): PiPermissionProfile | null {
  if (sandboxMode === "read_only") return "read_only";
  if (sandboxMode === undefined && approvalPolicy === undefined && options.resume) return "read_only";
  return sandboxMode === "workspace_write" && approvalPolicy === "on_request" ? "supervised" : null;
}

/**
 * The gate. Loaded last (no later handler can change an approved input) while `--no-extensions`
 * keeps owner, project and built-in extensions (MCP, codemode) off. Nested tool calls pass the
 * same hook; a handler error blocks the call; a gate that fails to load makes Pi exit.
 */
export const PI_PERMISSION_GATE_EXTENSION = `const ALLOW = new Set(["read", "ask_user", "matrix_routines"]);
const GATED = new Set(${JSON.stringify(Object.keys(GATED))});
const TITLE = ${JSON.stringify(PI_APPROVAL_DIALOG_TITLE)};
const MAX_SUBJECT = ${MAX_SUBJECT_CHARS};
const MAX_MESSAGE = ${MAX_MESSAGE_CHARS};
export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    if (ALLOW.has(event.toolName)) return undefined;
    if (!GATED.has(event.toolName) || !ctx.hasUI) return { block: true, reason: "This tool is not available in this chat." };
    const raw = event.toolName === "bash" ? event.input?.command : event.input?.path;
    const withSubject = typeof raw === "string" && raw.length > 0 && raw.length <= MAX_SUBJECT ? JSON.stringify({ tool: event.toolName, subject: raw }) : "";
    const message = withSubject && withSubject.length <= MAX_MESSAGE ? withSubject : JSON.stringify({ tool: event.toolName });
    const allowed = await ctx.ui.confirm(TITLE, message, { signal: ctx.signal, timeout: ${GATE_TIMEOUT_MS} });
    return allowed === true ? undefined : { block: true, reason: "The owner did not allow this tool call." };
  });
}
`;

const ApprovalDialogSchema = z.object({
  type: z.literal("extension_ui_request"),
  id: z.uuid(),
  method: z.literal("confirm"),
  title: z.literal(PI_APPROVAL_DIALOG_TITLE),
  message: z.string().max(MAX_MESSAGE_CHARS),
});
const PayloadSchema = z.object({
  tool: z.enum(["bash", "edit", "write"]),
  subject: z.string().min(1).max(MAX_SUBJECT_CHARS).optional(),
}).strict();

function payload(message: string): z.infer<typeof PayloadSchema> | undefined {
  try {
    const parsed = PayloadSchema.safeParse(JSON.parse(message));
    return parsed.success ? parsed.data : undefined;
  } catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function isApprovalDialog(value: unknown): value is { type: string; id?: unknown; title: string } {
  return value !== null && typeof value === "object" && "type" in value && value.type === "extension_ui_request"
    && "title" in value && value.title === PI_APPROVAL_DIALOG_TITLE;
}

interface Pending { nativeId: string; correlationId: string; timer: ReturnType<typeof setTimeout> }

/** At most 16 pending approvals and 128 remembered native ids per run; every timer is cleared on decision, close and dispose. */
export function createPiApprovalControl(options: {
  profile: PiPermissionProfile;
  threadId: string;
  homePath: string;
  now: () => Date;
  nextEventId: () => string;
  write: (frame: Record<string, unknown>) => void;
  emit: (events: AgentThreadEvent[]) => void;
  ttlMs?: number;
}) {
  const pending = new Map<string, Pending>();
  const handled = new Set<string>();
  const context = { threadId: options.threadId, homePath: options.homePath, now: options.now, nextEventId: options.nextEventId };
  let closed = false;
  const identity = (nativeId: string) => createHash("sha256").update(nativeId).digest("hex").slice(0, 32);
  function remember(nativeId: string) {
    handled.add(nativeId);
    if (handled.size > MAX_HANDLED) handled.delete(handled.values().next().value!);
  }
  function answer(nativeId: string, confirmed: boolean) {
    options.write({ type: "extension_ui_response", id: nativeId, confirmed });
  }
  function refuse(nativeId: string) {
    try { answer(nativeId, false); }
    catch (error: unknown) { logCodingAgentWarning("pi approval refusal failed", error); }
  }
  function forget(approvalId: string, entry: Pending) {
    clearTimeout(entry.timer);
    pending.delete(approvalId);
    remember(entry.nativeId);
  }
  return {
    /** True when the frame is a Matrix approval dialog (handled here, never as user input). */
    receive(value: unknown): boolean {
      if (!isApprovalDialog(value)) return false;
      const parsed = ApprovalDialogSchema.safeParse(value);
      if (!parsed.success) {
        // An unsafe id is never echoed back; Pi's own gate timeout blocks that call.
        if (typeof value.id === "string" && z.uuid().safeParse(value.id).success) refuse(value.id);
        else logCodingAgentWarning("pi approval request ignored", new Error("invalid approval dialog"));
        return true;
      }
      const nativeId = parsed.data.id;
      const hash = identity(nativeId);
      const approvalId = `appr_pi_${hash}`;
      if (pending.has(approvalId) || handled.has(nativeId)) return true;
      const request = payload(parsed.data.message);
      if (closed || options.profile !== "supervised" || !request || pending.size >= MAX_PENDING) {
        remember(nativeId);
        refuse(nativeId);
        return true;
      }
      const entry: Pending = {
        nativeId, correlationId: `corr_pi_${hash}`,
        timer: setTimeout(() => {
          if (pending.get(approvalId) !== entry) return;
          forget(approvalId, entry);
          refuse(nativeId);
          options.emit([supervisedApprovalWithdrawn(approvalId, context)]);
        }, options.ttlMs ?? SUPERVISED_TOOL_APPROVAL_TTL_MS),
      };
      entry.timer.unref?.();
      const gated = GATED[request.tool];
      let event: AgentThreadEvent;
      try {
        event = supervisedApprovalRequested({ tool: gated.tool, actionKind: gated.actionKind, approvalId, correlationId: entry.correlationId, ...(request.subject ? { subject: request.subject } : {}) }, context);
      } catch (error: unknown) {
        clearTimeout(entry.timer);
        remember(nativeId);
        refuse(nativeId);
        logCodingAgentWarning("pi approval request invalid", error);
        return true;
      }
      pending.set(approvalId, entry);
      options.emit([event]);
      return true;
    },
    /** False when the decision is late, duplicate, unknown, mis-correlated or not offered; nothing reaches Pi then. */
    submit(approvalId: string, request: Pick<ApprovalDecisionRequest, "decision" | "correlationId">): boolean {
      const entry = pending.get(approvalId);
      if (!entry || closed || request.correlationId !== entry.correlationId
        || !(SUPERVISED_APPROVAL_DECISIONS as readonly string[]).includes(request.decision)) return false;
      forget(approvalId, entry);
      try {
        answer(entry.nativeId, request.decision === "approve");
      } catch (error: unknown) {
        // Never replayed: the input stream is gone, so Pi's gate blocks the call. Withdraw the card.
        options.emit([supervisedApprovalWithdrawn(approvalId, context)]);
        throw error;
      }
      return true;
    },
    /** Run stop: every pending call is answered false (best effort) before Pi is aborted. */
    close() {
      closed = true;
      for (const [approvalId, entry] of [...pending]) {
        forget(approvalId, entry);
        refuse(entry.nativeId);
      }
    },
    /** Run over: drop state without answering. */
    dispose() {
      closed = true;
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
      handled.clear();
    },
  };
}
