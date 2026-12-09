import { useCallback, useEffect, useRef, useState } from "react";
import { brainErrorCopy, type BrainAskRequest, type BrainAskResult, type BrainAskSource } from "@matrix-os/contracts/brain";
import { BrainRequestError, type BrainClient } from "./brain-client.js";

export type BrainAskScope = NonNullable<BrainAskRequest["scope"]>;

export interface BrainAskTurn {
  question: string;
  scope: BrainAskScope;
  /** Retrieval results, shown as soon as they arrive (before the answer). */
  sources: BrainAskSource[] | null;
  searched: number | null;
  result: BrainAskResult | null;
  phase: "sources" | "answer" | "done";
  error: string | null;
}

function errorText(error: unknown): string {
  return brainErrorCopy(error instanceof BrainRequestError ? error.code : undefined);
}

function sumOf(record: Record<string, number>): number {
  return Object.values(record).reduce((total, value) => total + value, 0);
}

/**
 * One question at a time: sources first (fast retrieval), then the answer. A newer question
 * supersedes an older one; late answers to an old question are dropped.
 */
export function useBrainAsk(client: Pick<BrainClient, "ask" | "askSources">) {
  const [turn, setTurn] = useState<BrainAskTurn | null>(null);
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);

  const ask = useCallback((question: string, scope: BrainAskScope) => {
    const text = question.trim();
    if (!text) return;
    const id = ++request.current;
    const live = () => id === request.current;
    const sameScope = (other: BrainAskScope) => other.kind === scope.kind && (scope.kind === "all" || (other.kind === "note" && other.path === scope.path));
    // A retry of the same question keeps its sources on screen while it runs again.
    setTurn((current) => current && current.question === text && sameScope(current.scope)
      ? { ...current, result: null, phase: "answer", error: null }
      : { question: text, scope, sources: null, searched: null, result: null, phase: "sources", error: null });
    const input = { question: text, scope };
    client.askSources(input).then((retrieved) => {
      if (live()) setTurn(current => {
        if (!current || current.result) return current;
        return { ...current, sources: retrieved.sources, searched: sumOf(retrieved.searched),
          phase: current.phase === "sources" ? "answer" : current.phase };
      });
    }, (error: unknown) => {
      // The answer call still runs and carries its own sources.
      if (live()) console.debug("[brain] ask sources unavailable:", error instanceof Error ? error.name : typeof error);
    });
    client.ask(input).then((result) => {
      if (live()) setTurn((current) => current && { ...current, result, sources: result.sources, searched: sumOf(result.scope.searched), phase: "done" });
    }, (error: unknown) => {
      if (live()) setTurn((current) => current && { ...current, phase: "done", error: errorText(error) });
    });
  }, [client]);

  return { turn, ask };
}
