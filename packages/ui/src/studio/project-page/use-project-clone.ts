import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  parseStudioCloneReadResult, StudioCloneHereInputSchema, StudioProjectCheckoutError,
  type StudioCheckout, type StudioCloneAttempt, type StudioCloneFailureCode, type StudioCloneHereInput, type StudioCloneReadResult,
} from "@matrix-os/contracts/studio";
import type { StudioProjectCloneBinding } from "./project-page-host.js";

type CloneState =
  | { status: "idle" }
  | { status: "pending"; progressPercent?: number }
  | { status: "retired" | "recheck" | "retry" }
  | { status: "failed"; code: StudioCloneFailureCode };

interface CloneOperation {
  input: StudioCloneHereInput;
  binding: StudioProjectCloneBinding;
  catalogSignal: AbortSignal;
}

function matchesScope(operation: CloneOperation, binding: StudioProjectCloneBinding | null, catalogSignal: AbortSignal) {
  return operation.binding.key === binding?.key && operation.binding.signal === binding.signal
    && operation.catalogSignal === catalogSignal && !binding.signal.aborted && !catalogSignal.aborted;
}

const READ_INTERVAL_MS = 1_500;

function waitForReceipt(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const finished = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finished);
      resolve();
    };
    const timer = setTimeout(finished, READ_INTERVAL_MS);
    signal.addEventListener("abort", finished, { once: true });
  });
}

/** Keep an unresolved request on its original destination. A background tab retires only its observer. */
export function useProjectClone({ active, binding, catalogSignal, onConfirmed }: {
  active: boolean;
  binding: StudioProjectCloneBinding | null;
  catalogSignal: AbortSignal;
  onConfirmed(checkout: StudioCheckout): void;
}) {
  const [state, setState] = useState<CloneState>({ status: "idle" });
  const operationRef = useRef<CloneOperation | null>(null);
  const needsReadback = useRef(false);
  const view = useRef<AbortController | null>(null);
  const running = useRef<AbortSignal | null>(null);

  useLayoutEffect(() => {
    if (!active || !binding) return;
    const lifetime = new AbortController();
    view.current = lifetime;
    return () => {
      lifetime.abort();
      view.current = null;
      running.current = null;
    };
  }, [active, binding, catalogSignal]);

  const run = useCallback((operation: CloneOperation, send: boolean) => {
    if (!view.current || running.current || !matchesScope(operation, binding, catalogSignal)) return;
    const { input, binding: target } = operation;
    const signal = AbortSignal.any([view.current.signal, target.signal, catalogSignal]);
    if (signal.aborted) return;
    running.current = signal;
    needsReadback.current = true;
    setState({ status: "pending" });
    const { projectId, computerId, clientRequestId } = input;
    const attempt: StudioCloneAttempt = { projectId, computerId, clientRequestId };

    async function observe() {
      let payload: StudioCloneReadResult;
      try {
        payload = send ? await target.cloneHere(input, signal) : await target.getCloneHere(attempt, signal);
      } catch (error: unknown) {
        if (signal.aborted) return;
        if (!send || (error instanceof StudioProjectCheckoutError && error.code !== "unavailable")) throw error;
        payload = await target.getCloneHere(attempt, signal);
      }
      let dispatched = send;
      while (!signal.aborted) {
        const reply = parseStudioCloneReadResult(attempt, payload);
        if (!reply) { setState({ status: "recheck" }); return; }
        if (reply.status === "pending") {
          setState({ status: "pending", progressPercent: reply.progressPercent });
          if (!dispatched) await waitForReceipt(signal);
          dispatched = false;
          if (signal.aborted) return;
          payload = await target.getCloneHere(attempt, signal);
          continue;
        }
        needsReadback.current = false;
        if (reply.status === "confirmed") {
          operationRef.current = null;
          setState({ status: "idle" });
          onConfirmed(reply.checkout);
        } else if (reply.status === "failed") {
          operationRef.current = null;
          setState({ status: "failed", code: reply.code });
        } else setState({ status: "retry" });
        return;
      }
    }

    void observe().catch((error: unknown) => {
      if (signal.aborted) return;
      console.warn("[studio] Project clone receipt unavailable:", error instanceof Error ? error.name : "UnknownError");
      setState({ status: "recheck" });
    }).finally(() => {
      if (running.current === signal) running.current = null;
    });
  }, [binding, catalogSignal, onConfirmed]);

  useEffect(() => {
    const operation = operationRef.current;
    if (!active || !operation || !needsReadback.current) return;
    if (matchesScope(operation, binding, catalogSignal)) run(operation, false);
    else setState({ status: "retired" });
  }, [active, binding, catalogSignal, run]);

  return {
    state,
    start(destination: Omit<StudioCloneHereInput, "clientRequestId">) {
      if (!active || !view.current || !binding || running.current || needsReadback.current) return;
      const previous = operationRef.current;
      if (previous && !matchesScope(previous, binding, catalogSignal)) return;
      const unchanged = previous?.input.projectId === destination.projectId && previous.input.computerId === destination.computerId
        && previous.input.parentFolder === destination.parentFolder && previous.input.name === destination.name;
      const input = StudioCloneHereInputSchema.safeParse({ ...destination,
        clientRequestId: unchanged ? previous.input.clientRequestId : `req_${crypto.randomUUID()}` });
      if (!input.success) return;
      const operation = unchanged ? previous : { input: input.data, binding, catalogSignal };
      operationRef.current = operation;
      run(operation, true);
    },
    recheck() { if (operationRef.current) run(operationRef.current, false); },
  };
}
