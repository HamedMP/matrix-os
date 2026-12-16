import { useState } from "react";

/** Local state that starts again at `start` whenever `key` (a bound value or prop) changes, without an effect. */
export function useStartingAt<T>(key: unknown, start: T): [T, (next: T) => void] {
  const [state, setState] = useState({ key, value: start });
  const value = Object.is(state.key, key) ? state.value : start;
  return [value, (next) => setState({ key, value: next })];
}
