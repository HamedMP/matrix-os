import { AgentThreadEventSchema, canonicalAgentFailure } from "@matrix-os/contracts";
import type { CodingAgentProviderResumeState, CodingAgentProviderRunResult } from "./provider-adapter.js";

/**
 * A workspace harness session takes its sandbox when it launches and keeps it for every later turn. The resume state
 * records a read-only launch so a turn that must not change anything (Plan mode) is only typed into a session that
 * cannot. A missing record means writable or unknown, which is treated the same.
 */
export function withLaunchSandbox<T extends CodingAgentProviderResumeState>(state: T, sandboxMode: string | undefined): T {
  const { launchSandbox: _previous, ...rest } = state;
  return (sandboxMode === "read_only" ? { ...rest, launchSandbox: "read_only" } : rest) as T;
}

/** A read-only turn cannot be honoured by a live session that was launched writable. */
export function readOnlyTurnUnenforceable(turnSandboxMode: string | undefined, resumeState: CodingAgentProviderResumeState): boolean {
  return turnSandboxMode === "read_only" && resumeState.launchSandbox !== "read_only";
}

/** Fail the turn before anything reaches the harness; the session and its resume state are untouched. */
export function refuseReadOnlyTurn(input: {
  threadId: string; resumeState: CodingAgentProviderResumeState; now: () => Date; nextEventId: () => string;
}): CodingAgentProviderRunResult {
  const failure = canonicalAgentFailure("invalid_request")!;
  return {
    events: [AgentThreadEventSchema.parse({
      type: "thread.error", eventId: input.nextEventId(), threadId: input.threadId, occurredAt: input.now().toISOString(),
      error: { code: "agent_invalid_request", safeMessage: failure.safeMessage, retryable: false, recoveryActions: ["start_new_session"] },
    })],
    outcome: "failed",
    resumeState: input.resumeState,
  };
}
