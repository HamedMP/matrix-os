import { useCallback, useEffect, useRef, useState } from "react";
import { parseResearchResult, RESEARCH_DEADLINE_MS, RESEARCH_LIMITS, ResearchError, type ResearchClient, type ResearchResult } from "./research-model.js";

/** `done` carries every WS-7 status; `failed` and `timed_out` here are transport and deadline outcomes. */
export type ResearchState =
  | { phase: "idle" }
  | { phase: "loading"; question: string }
  | { phase: "done"; question: string; result: ResearchResult }
  | { phase: "failed"; question: string }
  | { phase: "timed_out"; question: string };

interface Run { id: number; controller: AbortController; timer: ReturnType<typeof setTimeout> }

/**
 * One research request at a time, with a deadline. A newer ask, Cancel, the deadline or unmount aborts
 * the running request; a late reply from an aborted run is ignored.
 */
export function useResearch(client: ResearchClient, deadlineMs = RESEARCH_DEADLINE_MS) {
  const [state, setState] = useState<ResearchState>({ phase: "idle" });
  const run = useRef<Run | null>(null);
  const nextId = useRef(0);

  const stop = useCallback(() => {
    const current = run.current;
    if (!current) return;
    clearTimeout(current.timer);
    current.controller.abort();
    run.current = null;
  }, []);

  /** `onResult` runs once, when this request's result is accepted (never for an aborted or late reply). */
  const ask = useCallback((raw: string, onResult?: (result: ResearchResult, question: string) => void) => {
    const question = raw.trim().slice(0, RESEARCH_LIMITS.questionChars);
    if (!question) return;
    stop();
    const id = ++nextId.current;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (run.current?.id !== id) return;
      stop();
      setState({ phase: "timed_out", question });
    }, deadlineMs);
    run.current = { id, controller, timer };
    setState({ phase: "loading", question });
    client.ask({ question }, controller.signal).then(
      (reply) => {
        if (run.current?.id !== id) return;
        stop();
        let result: ResearchResult;
        try {
          result = parseResearchResult(reply);
        } catch (error) {
          console.warn("[research] result rejected", error instanceof ResearchError ? error.code : "UnknownError");
          setState({ phase: "failed", question });
          return;
        }
        setState({ phase: "done", question, result });
        onResult?.(result, question);
      },
      (error: unknown) => {
        if (run.current?.id !== id) return;
        stop();
        console.warn("[research] ask failed", error instanceof ResearchError ? error.code : error instanceof Error ? error.name : "UnknownError");
        setState({ phase: "failed", question });
      },
    );
  }, [client, deadlineMs, stop]);

  /** Stops the running request; returns its question so the input can take it back. */
  const cancel = useCallback((): string | null => {
    if (state.phase !== "loading") return null;
    stop();
    setState({ phase: "idle" });
    return state.question;
  }, [state, stop]);

  useEffect(() => stop, [stop]);

  return { state, ask, cancel };
}
