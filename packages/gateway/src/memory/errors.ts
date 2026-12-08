export class MemoryNotFoundError extends Error {
  constructor() { super("Memory not found"); this.name = "MemoryNotFoundError"; }
}
/** The write's base revision no longer matches. Carries the current item so the UI can offer Keep mine / Use theirs. */
export class MemoryConflictError extends Error {
  constructor(readonly currentRevision: number) { super("Memory conflict"); this.name = "MemoryConflictError"; }
}
export class MemoryLimitError extends Error {
  constructor(readonly limit: "pinned" | "suppressions") { super("Memory limit reached"); this.name = "MemoryLimitError"; }
}
/** Learning is paused, switched off for the chat or host, or the fact was suppressed: nothing is stored. */
export class MemoryNotStoredError extends Error {
  constructor(readonly reason: "paused" | "chat_off" | "host_off" | "suppressed" | "shared_chat") {
    super("Memory not stored"); this.name = "MemoryNotStoredError";
  }
}
export class MemoryUnavailableError extends Error {
  constructor(readonly reason: string) { super("Memory unavailable"); this.name = "MemoryUnavailableError"; }
}
