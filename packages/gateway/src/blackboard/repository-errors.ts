/** Errors and the write-time validator hook of the blackboard repository. */
import type { BlackboardView } from "@matrix-os/contracts/blackboard";

export class BlackboardConflictError extends Error {
  constructor(readonly latestRevision: number, readonly reason: "stale" | "home-view" = "stale") {
    super("Blackboard conflict");
    this.name = "BlackboardConflictError";
  }
}

export class BlackboardNotFoundError extends Error {
  constructor() {
    super("Blackboard view not found");
    this.name = "BlackboardNotFoundError";
  }
}

export interface ValidationIssue {
  rule: string;
  message: string;
  nodeId?: string;
}

/** Design-rule check run inside the write transaction (see validate.ts). Restores skip it: recovery is never blocked. */
export type ViewValidator = (view: BlackboardView, author: "owner" | "kernel", turnText?: string) => ValidationIssue[];

export class BlackboardValidationError extends Error {
  constructor(readonly issues: ValidationIssue[]) {
    super("Blackboard validation failed");
    this.name = "BlackboardValidationError";
  }
}
