import { outlineButton } from "./tree.js";

/** A neutral way to reach the host prompt from a trust-prompt block; never worded as an answer. */
export function ReviewButton({ id, emit }: { id: string; emit: (event: string, payload: unknown) => void }) {
  return (
    <button type="button" onClick={() => emit("review", { id })} style={outlineButton}>Review</button>
  );
}
