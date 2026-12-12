import { BRAIN_ERROR_STATUS, type BrainErrorCode } from "@matrix-os/contracts/brain";

/** Typed Brain failure. One mapper turns it into a generic body; nothing raw reaches the client. */
export class BrainError extends Error {
  constructor(readonly code: BrainErrorCode, readonly details?: Record<string, unknown>) {
    super(code);
    this.name = "BrainError";
  }
}

export function brainErrorResponse(code: BrainErrorCode): { status: number; body: { error: string; code: BrainErrorCode } } {
  return { status: BRAIN_ERROR_STATUS[code], body: { error: "Brain request failed", code } };
}
