import { createHash } from "node:crypto";
import {
  AgentThreadEventSchema,
  SUPERVISED_TOOL_APPROVAL_TTL_MS,
  supervisedToolApprovalCopy,
  type AgentThreadEvent,
  type ApprovalDecisionRequest,
} from "@matrix-os/contracts";
import { approvalCardSubject } from "../chat/claude-builtin-tool-approval.js";
import { logCodingAgentWarning } from "./diagnostics.js";

/**
 * OpenCode supervised approvals (spec 2783, "OpenCode supervised approvals").
 * OpenCode's `permission.asked` becomes a Chat approval; the owner's decision is
 * replied as `once` or `reject`. OpenCode's `always` is never used: it approves a
 * wildcard pattern for every session in the project (spike, OpenCode 1.19.6).
 */
export type OpenCodePermissionProfile = "read_only" | "supervised";

const rule = (permission: string, action: "allow" | "ask" | "deny") => ({ permission, pattern: "*", action });
export const OPENCODE_READ_ONLY_PERMISSIONS = [
  rule("*", "deny"),
  ...["read", "glob", "grep", "list", "question"].map(permission => rule(permission, "allow")),
];
// Last match wins: reads run freely, shell/edit/web fetch ask, everything else stays denied.
export const OPENCODE_SUPERVISED_PERMISSIONS = [
  ...OPENCODE_READ_ONLY_PERMISSIONS,
  ...["bash", "edit", "webfetch"].map(permission => rule(permission, "ask")),
];

const GATED = {
  bash: { tool: "Bash", actionKind: "command" },
  edit: { tool: "Edit", actionKind: "file_change" },
  webfetch: { tool: "WebFetch", actionKind: "network" },
} as const;
type GatedPermission = keyof typeof GATED;
const NATIVE_ID = /^per_[A-Za-z0-9]{1,64}$/;
const MAX_PENDING = 16;
const MAX_DECIDED = 128;
const MAX_SUBJECT_CHARS = 4_000;
const DECISIONS = ["approve", "decline", "cancel"] as const;

/** Only read_only, or workspace_write with on_request approvals, can be enforced. */
export function openCodePermissionProfile(sandboxMode: string | undefined, approvalPolicy: string | undefined): OpenCodePermissionProfile | null {
  if (sandboxMode === "read_only") return "read_only";
  return sandboxMode === "workspace_write" && approvalPolicy === "on_request" ? "supervised" : null;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isGated(value: unknown): value is GatedPermission {
  return typeof value === "string" && Object.hasOwn(GATED, value);
}

/** Raw subject for the card; sanitized by the provider before anything is published. */
function rawSubject(permission: GatedPermission, record: Record<string, unknown>): string | undefined {
  const metadata = object(record.metadata) ?? {};
  const pattern = Array.isArray(record.patterns) ? record.patterns[0] : undefined;
  const candidates = permission === "bash" ? [metadata.command, pattern]
    : permission === "edit" ? [pattern, metadata.filepath]
      : [metadata.url, pattern];
  const value = candidates.find((candidate): candidate is string => typeof candidate === "string" && candidate.trim().length > 0);
  return value && value.length <= MAX_SUBJECT_CHARS ? value : undefined;
}

type Reply = (nativeId: string, reply: "once" | "reject") => Promise<unknown>;
interface Pending { nativeId: string; sessionID: string; correlationId: string; timer: ReturnType<typeof setTimeout>; deciding: boolean }

/** At most 16 pending approvals and 128 remembered native ids per run; every timer is cleared on decision, close and clear. */
export function createOpenCodePermissionController(options: {
  profile: OpenCodePermissionProfile;
  emit: (record: Record<string, unknown>) => void;
  reply: Reply;
  ttlMs?: number;
}) {
  const pending = new Map<string, Pending>();
  const handled = new Set<string>();
  let closed = false;
  const identity = (nativeId: string) => createHash("sha256").update(nativeId).digest("hex").slice(0, 32);
  function remember(nativeId: string) {
    handled.add(nativeId);
    if (handled.size > MAX_DECIDED) handled.delete(handled.values().next().value!);
  }
  function rejectNative(nativeId: string) {
    void options.reply(nativeId, "reject").catch(error => logCodingAgentWarning("OpenCode permission reject failed", error));
  }
  function forget(approvalId: string, entry: Pending) {
    clearTimeout(entry.timer);
    pending.delete(approvalId);
    remember(entry.nativeId);
  }
  function withdraw(approvalId: string, entry: Pending) {
    forget(approvalId, entry);
    options.emit({ type: "matrix.approval.resolved", sessionID: entry.sessionID, approvalId, decision: "cancel" });
  }
  return {
    asked(value: unknown) {
      const record = object(value);
      const nativeId = record?.id;
      if (!record || typeof nativeId !== "string" || !NATIVE_ID.test(nativeId)) {
        logCodingAgentWarning("OpenCode permission request ignored", new Error("invalid request id"));
        return;
      }
      const hash = identity(nativeId);
      const approvalId = `appr_opencode_${hash}`;
      if (pending.has(approvalId) || handled.has(nativeId)) return;
      const permission = record.permission;
      if (closed || options.profile !== "supervised" || !isGated(permission) || pending.size >= MAX_PENDING || typeof record.sessionID !== "string") {
        remember(nativeId);
        rejectNative(nativeId);
        return;
      }
      const entry: Pending = {
        nativeId, sessionID: record.sessionID, correlationId: `corr_opencode_${hash}`, deciding: false,
        timer: setTimeout(() => {
          if (entry.deciding || pending.get(approvalId) !== entry) return;
          withdraw(approvalId, entry);
          rejectNative(nativeId);
        }, options.ttlMs ?? SUPERVISED_TOOL_APPROVAL_TTL_MS),
      };
      entry.timer.unref?.();
      pending.set(approvalId, entry);
      const subject = rawSubject(permission, record);
      options.emit({
        type: "matrix.approval.requested", sessionID: entry.sessionID, approvalId,
        correlationId: entry.correlationId, permission, ...(subject ? { subject } : {}),
      });
    },
    /** OpenCode resolved a request itself (e.g. sibling asks after a reject): withdraw its card. */
    replied(nativeId: string) {
      const approvalId = `appr_opencode_${identity(nativeId)}`;
      const entry = pending.get(approvalId);
      if (entry && !entry.deciding) withdraw(approvalId, entry);
    },
    /** False when the decision is late, duplicate, unknown, mis-correlated or not offered; nothing is replied then. */
    async submit(approvalId: string, request: Pick<ApprovalDecisionRequest, "decision" | "correlationId">): Promise<boolean> {
      const entry = pending.get(approvalId);
      if (!entry || entry.deciding || closed || request.correlationId !== entry.correlationId
        || !(DECISIONS as readonly string[]).includes(request.decision)) return false;
      entry.deciding = true;
      try {
        const result = await options.reply(entry.nativeId, request.decision === "approve" ? "once" : "reject");
        if (result !== true) throw new Error("OpenCode permission reply unconfirmed");
      } catch (error: unknown) {
        // Never replay an admitted decision: withdraw the card and make sure the tool does not run.
        if (pending.get(approvalId) === entry) withdraw(approvalId, entry);
        rejectNative(entry.nativeId);
        throw error;
      }
      if (pending.get(approvalId) === entry) forget(approvalId, entry);
      return true;
    },
    /** Run stop: OpenCode keeps asks pending after an abort, so each one is rejected (best effort). */
    close() {
      closed = true;
      for (const [approvalId, entry] of [...pending]) {
        forget(approvalId, entry);
        if (!entry.deciding) rejectNative(entry.nativeId);
      }
    },
    /** Server gone: drop state without replying. */
    clear() {
      closed = true;
      for (const entry of pending.values()) clearTimeout(entry.timer);
      pending.clear();
      handled.clear();
    },
  };
}

/** Canonical events for the server process's approval records; never publishes raw OpenCode text. */
export function openCodeApprovalEvents(record: Record<string, unknown>, context: {
  threadId: string; homePath: string; now: () => Date; nextEventId: () => string;
}): AgentThreadEvent[] {
  const base = { eventId: context.nextEventId(), threadId: context.threadId, occurredAt: context.now().toISOString() };
  if (record.type === "matrix.approval.resolved") {
    return [AgentThreadEventSchema.parse({ ...base, type: "approval.resolved", approvalId: record.approvalId, decision: "cancel" })];
  }
  if (!isGated(record.permission)) throw new Error("OpenCode approval permission unavailable");
  const gated = GATED[record.permission];
  const copy = supervisedToolApprovalCopy(gated.tool);
  const raw = typeof record.subject === "string" ? record.subject : undefined;
  const subject = raw && approvalCardSubject(record.permission === "webfetch" ? raw.replace(/^https?:\/\//i, "") : raw, context.homePath);
  const event = (title: string) => AgentThreadEventSchema.safeParse({
    ...base, type: "approval.requested",
    approval: {
      approvalId: record.approvalId, threadId: context.threadId, title, safeDescription: copy.summary,
      risk: copy.risk, actionKind: gated.actionKind, allowedDecisions: [...DECISIONS], correlationId: record.correlationId,
    },
  });
  const titled = subject ? event(`${copy.title} · “${subject}”`) : undefined;
  if (titled?.success) return [titled.data];
  const plain = event(copy.title);
  if (!plain.success) throw new Error("OpenCode approval request invalid");
  return [plain.data];
}
