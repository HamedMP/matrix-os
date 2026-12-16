/**
 * Shared types of the blackboard's App OS operation handlers (spec 2797 →
 * Data layer). A handler receives input already parsed by its contract schema
 * and returns a native value; the runner in `index.ts` checks scopes first and
 * projects the result through the contract's output schema after.
 */
import type { AppOsErrorCode } from "@matrix-os/contracts/app-os";
import type { RequestPrincipal } from "../../request-principal.js";

export interface OpContext {
  /** The authenticated owner. Its `userId` is the owner of the view. */
  principal: RequestPrincipal;
  /** The view whose source or action runs the operation. Its scopes and grants apply. */
  viewId: string;
}

export interface OpSink {
  event(event: unknown): void;
  /** Ends the stream. Called at most once by a handler. */
  close(reason: "closed" | "unavailable"): void;
}

export interface CallHandler {
  kind: "call";
  run(input: never, ctx: OpContext): Promise<unknown>;
}
export interface SubscribeHandler {
  kind: "subscribe";
  /** Starts the stream; events go to `sink` after the contract's event schema projects them. */
  open(input: never, ctx: OpContext, sink: OpSink): Promise<{ close(): void }>;
}
export type OpHandler = CallHandler | SubscribeHandler;

/** A failure a handler means to report. Anything else becomes `unavailable`. */
export class OpError extends Error {
  constructor(readonly code: Exclude<AppOsErrorCode, "approval_required" | "undeclared">) {
    super(code);
    this.name = "OpError";
  }
}

export interface OpLog {
  warn(message: string, detail?: Record<string, string>): void;
}

export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

export function chatOwner(ctx: OpContext) {
  return { type: "personal" as const, ownerId: ctx.principal.userId };
}
