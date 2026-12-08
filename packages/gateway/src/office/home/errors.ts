import type { OfficeHomeErrorCode } from "@matrix-os/contracts/office-home";

/** A typed failure of the office home service; routes map it through {@link officeHomeErrorCodeFor}. */
export class OfficeHomeError extends Error {
  constructor(readonly code: OfficeHomeErrorCode) {
    super(code);
    this.name = "OfficeHomeError";
  }
}

/** One mapping for every route: typed errors keep their code, anything else is `internal`. */
export function officeHomeErrorCodeFor(error: unknown): OfficeHomeErrorCode {
  return error instanceof OfficeHomeError ? error.code : "internal";
}

/** Logs the real failure server-side; clients only ever see the generic body for the code. */
export function logOfficeHomeFailure(operation: string, code: OfficeHomeErrorCode, error: unknown): void {
  if (error instanceof OfficeHomeError && code !== "internal") return;
  console.error(`[office-home] ${operation} failed (${code})`, error instanceof Error ? error.name : "UnknownError", error instanceof Error ? error.message.slice(0, 300) : "");
}
