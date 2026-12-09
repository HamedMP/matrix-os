import { createCodingRunLifetime, explicitCodingRunTimeout } from "./coding-run-lifetime.js";
import { randomUUID } from "node:crypto";
import type { AgentThreadEvent, AgentThreadSummary, CreateAgentTurnRequest } from "@matrix-os/contracts";
import type { RequestPrincipal } from "../request-principal.js";
import {
  parseCodingAgentProviderRunResult,
  type CodingAgentProviderAdapter,
  type CodingAgentProviderEventBatch,
  type CodingAgentProviderResumeState,
} from "./provider-adapter.js";

const DEFAULT_MAX_DISPATCHES = 100;

interface DispatchEntry {
  controller: AbortController;
  startedAtMs: number;
  abortReason?: "timeout" | "explicit" | "shutdown" | "detached";
  backgroundExecution?: boolean;
  promise?: Promise<void>;
}

export interface CodingAgentTurnDispatchReservation {
  id: string;
  entry: DispatchEntry;
}

export interface CodingAgentTurnDispatcherOptions {
  getProvider(providerId: string): CodingAgentProviderAdapter;
  markRunning(ownerId: string, threadId: string, turnId: string): Promise<void>;
  publishEvents?(input: {
    ownerId: string;
    threadId: string;
    turnId: string;
    batch: CodingAgentProviderEventBatch;
  }): Promise<void | boolean>;
  finish(input: {
    ownerId: string;
    threadId: string;
    turnId: string;
    providerEvents: AgentThreadEvent[];
    outcome: "completed" | "failed" | "aborted" | "delivered";
    resumeState?: CodingAgentProviderResumeState;
  }): Promise<void>;
  nextEventId(): string;
  now(): Date;
  logFailure(scope: string, err: unknown): void;
  maxDispatches?: number;
  /** Optional trusted caller timebox; omitted for ordinary owner turns. */
  timeoutMs?: number;
}

export interface CodingAgentTurnDispatchInput {
  principal: RequestPrincipal;
  thread: AgentThreadSummary;
  providerResumeState: CodingAgentProviderResumeState;
  turn: {
    turnId: string;
    message: string;
    attachments?: CreateAgentTurnRequest["attachments"];
    model?: CreateAgentTurnRequest["model"];
    modelOptions?: CreateAgentTurnRequest["modelOptions"];
    approvalPolicy?: CreateAgentTurnRequest["approvalPolicy"];
    sandboxMode?: CreateAgentTurnRequest["sandboxMode"];
  };
}

export function createCodingAgentTurnDispatcher(options: CodingAgentTurnDispatcherOptions) {
  const maxDispatches = Math.max(1, Math.min(
    options.maxDispatches ?? DEFAULT_MAX_DISPATCHES,
    DEFAULT_MAX_DISPATCHES,
  ));
  const timeoutMs = explicitCodingRunTimeout(options.timeoutMs);
  const active = new Map<string, DispatchEntry>();
  let closed = false;

  function sweepExpired(): void {
    if (timeoutMs === undefined) return;
    for (const entry of active.values()) {
      if (entry.startedAtMs <= Date.now() - timeoutMs) {
        entry.abortReason ??= "timeout";
        entry.controller.abort();
      }
    }
  }

  async function dispatch(input: CodingAgentTurnDispatchInput, entry: DispatchEntry): Promise<void> {
    const lifetime = createCodingRunLifetime(entry.controller.signal, timeoutMs);
    const signal = lifetime.signal;
    try {
      await options.markRunning(input.principal.userId, input.thread.id, input.turn.turnId);
      const provider = options.getProvider(input.thread.providerId);
      if (!provider.resumeTurn) throw new Error("Provider turn resume unavailable");
      const combinedSignal = signal;
      const providerPromise = Promise.resolve().then(() => provider.resumeTurn!({
        principal: input.principal,
        thread: input.thread,
        turn: input.turn,
        resumeState: input.providerResumeState,
        signal: combinedSignal,
        now: options.now,
        nextEventId: options.nextEventId,
        ...(options.publishEvents ? {
          publishEvents: (batch) => entry.abortReason === "detached" ? Promise.resolve() : options.publishEvents!({
            ownerId: input.principal.userId,
            threadId: input.thread.id,
            turnId: input.turn.turnId,
            batch,
          }),
        } : {}),
      }));
      const providerResult = await new Promise<Awaited<typeof providerPromise>>((resolve, reject) => {
        const rejectAborted = () => reject(new Error("Turn dispatch aborted"));
        if (combinedSignal.aborted) {
          rejectAborted();
          return;
        }
        combinedSignal.addEventListener("abort", rejectAborted, { once: true });
        providerPromise.then(resolve, reject).finally(() => {
          combinedSignal.removeEventListener("abort", rejectAborted);
        });
      });
      if (entry.abortReason === "detached") return;
      const parsed = parseCodingAgentProviderRunResult(providerResult, input.thread.id);
      if (!parsed.outcome) throw new Error("Provider turn outcome unavailable");
      await options.finish({
        ownerId: input.principal.userId,
        threadId: input.thread.id,
        turnId: input.turn.turnId,
        providerEvents: parsed.events,
        outcome: parsed.outcome,
        resumeState: parsed.resumeState,
      });
    } catch (err: unknown) {
      if (entry.abortReason === "detached") return;
      options.logFailure("provider turn failed", err);
      await options.finish({
        ownerId: input.principal.userId,
        threadId: input.thread.id,
        turnId: input.turn.turnId,
        providerEvents: [],
        outcome: !lifetime.timedOut() && (entry.abortReason === "explicit" || entry.abortReason === "shutdown")
          ? "aborted"
          : "failed",
      });
    } finally { lifetime.dispose(); }
  }

  return {
    get idle() { return active.size === 0; },
    reserve(): CodingAgentTurnDispatchReservation | null {
      if (closed) return null;
      sweepExpired();
      if (active.size >= maxDispatches) return null;
      const reservation = {
        id: `reservation_${randomUUID()}`,
        entry: { controller: new AbortController(), startedAtMs: Date.now() },
      };
      active.set(reservation.id, reservation.entry);
      return reservation;
    },

    release(reservation: CodingAgentTurnDispatchReservation): void {
      active.delete(reservation.id);
    },

    start(reservation: CodingAgentTurnDispatchReservation, input: CodingAgentTurnDispatchInput): void {
      active.delete(reservation.id);
      reservation.entry.startedAtMs = Date.now();
      reservation.entry.backgroundExecution = !!input.providerResumeState.backgroundRef || !!options.getProvider(input.thread.providerId).backgroundExecution;
      active.set(input.turn.turnId, reservation.entry);
      const promise = dispatch(input, reservation.entry)
        .catch((err: unknown) => options.logFailure("turn dispatch finalization failed", err))
        .finally(() => active.delete(input.turn.turnId));
      reservation.entry.promise = promise;
    },

    abort(turnId: string): void {
      const entry = active.get(turnId);
      if (!entry) return;
      entry.abortReason ??= "explicit";
      entry.controller.abort();
    },

    async shutdown(): Promise<void> {
      closed = true;
      for (const entry of active.values()) {
        entry.abortReason ??= entry.backgroundExecution ? "detached" : "shutdown";
        entry.controller.abort();
      }
      await Promise.allSettled(
        [...active.values()]
          .map((entry) => entry.promise)
          .filter((promise): promise is Promise<void> => Boolean(promise)),
      );
      active.clear();
    },
  };
}

export type CodingAgentTurnDispatcher = ReturnType<typeof createCodingAgentTurnDispatcher>;
