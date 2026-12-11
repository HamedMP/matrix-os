import type { StudioSourceControlErrorCode } from "@matrix-os/contracts/studio";

/** A failure the client may show by code; details stay in the gateway log. */
export class SourceControlError extends Error {
  constructor(readonly code: StudioSourceControlErrorCode) {
    super(code);
    this.name = "SourceControlError";
  }
}
