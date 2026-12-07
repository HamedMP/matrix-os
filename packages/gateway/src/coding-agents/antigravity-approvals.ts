import { randomBytes } from "node:crypto";
import {
  AgentThreadEventSchema,
  SUPERVISED_TOOL_APPROVAL_TTL_MS,
  type AgentThreadEvent,
  type ApprovalDecisionRequest,
} from "@matrix-os/contracts";
import type { AntigravityPermissionDecision } from "./antigravity-acp.js";
import { codexCommandPreview } from "./codex-command-preview.mjs";

/**
 * Routes agy's ACP permission requests to the canonical Chat approval flow.
 * Each request becomes one `approval.requested` card with Matrix-authored copy;
 * the owner's decision answers agy once. Standing grants are never offered.
 * Approved actions still run inside the read-only bubblewrap sandbox, so the
 * copy says plainly that they can read files but not change them. A command
 * card names its command through the shared command-preview policy (the same
 * one its tool activity uses), so several pending cards can be told apart.
 */
const DEFAULT_MAX_PENDING = 32;
/** Room left in the 600-character description after the Matrix-authored copy. */
const MAX_APPROVAL_COMMAND_CHARS = 200;

type Copy = { title: string; safeDescription: string; actionKind: "command" | "file_change" | "other" };
const COMMAND: Copy = {
  title: "Run command",
  safeDescription: "Antigravity wants to run a command. If you allow it, it runs once inside the Matrix sandbox, where your project is read-only: it can read files but cannot change them.",
  actionKind: "command",
};
const FILE_CHANGE: Copy = {
  title: "Change files",
  safeDescription: "Antigravity wants to change files. Antigravity Chat is read-only on this computer, so your files stay unchanged even if you allow it.",
  actionKind: "file_change",
};
const OTHER: Copy = {
  title: "Use a tool",
  safeDescription: "Antigravity wants to use a tool. If you allow it, it runs once inside the Matrix sandbox, where your project is read-only: it can read files but cannot change them.",
  actionKind: "other",
};
const COPY_BY_KIND: Record<string, Copy> = { execute: COMMAND, edit: FILE_CHANGE, delete: FILE_CHANGE, move: FILE_CHANGE };

/** The command a card names, or nothing when the shared policy withholds it (paths, credentials, several lines). */
function commandPreview(commandLine: string | undefined): { body: string; truncated: boolean } | undefined {
  const { preview } = codexCommandPreview(commandLine, "approval");
  if (!preview) return undefined;
  const points = Array.from(preview);
  return points.length <= MAX_APPROVAL_COMMAND_CHARS ? { body: preview, truncated: false }
    : { body: `${points.slice(0, MAX_APPROVAL_COMMAND_CHARS - 1).join("")}…`, truncated: true };
}

function commandCopy(preview: { body: string; truncated: boolean }): Copy & { preview: { title: string; body: string; truncated: boolean } } {
  return {
    ...COMMAND,
    safeDescription: `Antigravity wants to run this command: ${preview.body} If you allow it, it runs once inside the Matrix sandbox, where your project is read-only: it can read files but cannot change them.`,
    preview: { title: "Command", ...preview },
  };
}

/** The approval is gone (decided, expired, withdrawn) or belongs to another thread. */
export class AntigravityApprovalUnavailableError extends Error {
  constructor() {
    super("Antigravity approval is no longer pending");
    this.name = "AntigravityApprovalUnavailableError";
  }
}

interface Pending {
  threadId: string;
  correlationId: string;
  allowOnce: boolean;
  settle(decision: AntigravityPermissionDecision): void;
}

export interface AntigravityApprovalRequest {
  threadId: string;
  kind?: string;
  /** agy offered an `allow_once` option; without one Matrix only offers Decline. */
  allowOnce: boolean;
  /** agy's command line for an `execute` request; shown only through the command-preview policy. */
  commandLine?: string;
  /** Aborts when the turn ends or agy withdraws the request. */
  signal: AbortSignal;
  /** Publishes the card and any provider-side resolution (expiry, withdrawal). */
  emit(events: AgentThreadEvent[]): void;
  now: () => Date;
  nextEventId: () => string;
}

export function createAntigravityApprovalBroker(options: {
  /** Test seam; never longer than the supervised approval timeout. */
  ttlMs?: number;
  maxPending?: number;
}) {
  const ttlMs = Math.max(1, Math.min(options.ttlMs ?? SUPERVISED_TOOL_APPROVAL_TTL_MS, SUPERVISED_TOOL_APPROVAL_TTL_MS));
  const maxPending = Math.max(1, Math.min(options.maxPending ?? DEFAULT_MAX_PENDING, DEFAULT_MAX_PENDING));
  const pending = new Map<string, Pending>();
  const id = (prefix: string) => `${prefix}${randomBytes(16).toString("hex")}`;
  const resolvedEvent = (clock: { now: () => Date; nextEventId: () => string }, threadId: string, approvalId: string, decision: ApprovalDecisionRequest["decision"]) =>
    AgentThreadEventSchema.parse({ type: "approval.resolved", eventId: clock.nextEventId(), threadId, occurredAt: clock.now().toISOString(), approvalId, decision });

  return {
    request(input: AntigravityApprovalRequest): Promise<AntigravityPermissionDecision> {
      if (input.signal.aborted) return Promise.resolve("cancelled");
      if (pending.size >= maxPending) return Promise.resolve("reject_once");
      const approvalId = id("appr_agy_");
      const correlationId = id("corr_agy_");
      const kindCopy = (input.kind && Object.hasOwn(COPY_BY_KIND, input.kind) ? COPY_BY_KIND[input.kind] : undefined) ?? OTHER;
      const preview = kindCopy === COMMAND ? commandPreview(input.commandLine) : undefined;
      const card = (copy: Copy) => AgentThreadEventSchema.safeParse({
        type: "approval.requested", eventId: input.nextEventId(), threadId: input.threadId, occurredAt: input.now().toISOString(),
        approval: {
          approvalId, threadId: input.threadId, ...copy, risk: "medium",
          allowedDecisions: input.allowOnce ? ["approve", "decline"] : ["decline"],
          expiresAt: new Date(input.now().getTime() + ttlMs).toISOString(),
          correlationId,
        },
      });
      // The command filter and the contract differ (e.g. `./tmp/` paths): a preview
      // the contract refuses falls back to the generic card rather than throwing.
      const named = preview ? card(commandCopy(preview)) : undefined;
      const requested = named?.success ? named : card(kindCopy);
      if (!requested.success) return Promise.resolve("reject_once");
      return new Promise<AntigravityPermissionDecision>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => withdraw("cancelled");
        const finish = (decision: AntigravityPermissionDecision) => {
          if (pending.get(approvalId)?.settle !== settle) return false;
          pending.delete(approvalId);
          clearTimeout(timer);
          input.signal.removeEventListener("abort", onAbort);
          resolve(decision);
          return true;
        };
        // Expiry and withdrawal are recorded by the provider; owner decisions are recorded by the thread store.
        const withdraw = (decision: AntigravityPermissionDecision) => {
          if (finish(decision)) input.emit([resolvedEvent(input, input.threadId, approvalId, "cancel")]);
        };
        const settle = (decision: AntigravityPermissionDecision) => { finish(decision); };
        pending.set(approvalId, { threadId: input.threadId, correlationId, allowOnce: input.allowOnce, settle });
        timer = setTimeout(() => withdraw("reject_once"), ttlMs);
        timer.unref?.();
        input.signal.addEventListener("abort", onAbort, { once: true });
        input.emit([requested.data]);
      });
    },
    /** Applies the owner's decision and returns the events the thread store records. */
    submit(input: { threadId: string; approvalId: string; request: ApprovalDecisionRequest; now: () => Date; nextEventId: () => string }): AgentThreadEvent[] {
      const entry = pending.get(input.approvalId);
      if (!entry || entry.threadId !== input.threadId || entry.correlationId !== input.request.correlationId) {
        throw new AntigravityApprovalUnavailableError();
      }
      const allowed = input.request.decision === "approve" && entry.allowOnce;
      const applied = allowed ? "approve" : input.request.decision === "cancel" ? "cancel" : "decline";
      entry.settle(allowed ? "allow_once" : "reject_once");
      return [
        resolvedEvent(input, input.threadId, input.approvalId, applied),
        AgentThreadEventSchema.parse({ type: "thread.status", eventId: input.nextEventId(), threadId: input.threadId, occurredAt: input.now().toISOString(), status: "running" }),
      ];
    },
    get size() { return pending.size; },
  };
}

export type AntigravityApprovalBroker = ReturnType<typeof createAntigravityApprovalBroker>;
