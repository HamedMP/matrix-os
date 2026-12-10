import type { AcademyErrorCode } from "@matrix-os/contracts/academy";

/** A typed Academy failure; the operation layer maps it to an App OS code. Never carries user text. */
export class AcademyError extends Error {
  constructor(readonly code: AcademyErrorCode) {
    super(code);
    this.name = "AcademyError";
  }
}
