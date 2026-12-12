import { useEffect, useRef, useState } from "react";
import { brainErrorCopy, type BrainSearchResponse } from "@matrix-os/contracts/brain";
import { BrainRequestError, type BrainClient } from "./brain-client.js";

const PAGE_SIZE = 20;

export interface BrainSearchState {
  response: BrainSearchResponse | null;
  pending: boolean;
  error: string | null;
}

/** Debounced search. The last response stays until a newer one arrives; stale answers are dropped. */
export function useBrainSearch(client: Pick<BrainClient, "search">, query: string, debounceMs: number): BrainSearchState {
  const [state, setState] = useState<BrainSearchState>({ response: null, pending: false, error: null });
  const request = useRef(0);
  useEffect(() => {
    const q = query.trim();
    const id = ++request.current;
    if (!q) {
      setState({ response: null, pending: false, error: null });
      return;
    }
    setState((current) => ({ ...current, pending: true }));
    const timer = setTimeout(() => {
      client.search(q, PAGE_SIZE).then((response) => {
        if (id === request.current) setState({ response, pending: false, error: null });
      }, (failure: unknown) => {
        if (id !== request.current) return;
        const error = brainErrorCopy(failure instanceof BrainRequestError ? failure.code : undefined);
        setState((current) => ({ ...current, pending: false, error }));
      });
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [client, query, debounceMs]);
  return state;
}
