import { useState } from "react";

/**
 * Local state that starts again at `start` whenever `key` (a bound value or prop)
 * changes, without an effect. Every change of key restarts it, including a
 * return to an earlier key (false → true → false), so a control never keeps a
 * stale local value after its binding moves.
 */
export function useStartingAt<T>(key: unknown, start: T): [T, (next: T) => void] {
  const [state, setState] = useState({ key, value: start });
  let current = state;
  if (!Object.is(state.key, key)) {
    current = { key, value: start };
    setState(current);
  }
  return [current.value, (next) => setState({ key, value: next })];
}
