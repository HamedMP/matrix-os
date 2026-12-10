export const CODEX_CONTROL_SOCKET_MAX_BYTES: number;
export class CodexControlPathUnavailable extends Error {
  constructor(options?: ErrorOptions);
}
export interface CodexControlRuntimeOptions {
  env?: Record<string, string | undefined>;
  tmpRoot?: string;
  uid?: number;
  create?: boolean;
}
export function codexDefaultControlPath(homePath: string, sessionId: string): string;
export function codexRuntimeControlSocketName(homePath: string, sessionId: string): string;
export function codexControlRuntimeDirectory(options?: CodexControlRuntimeOptions): Promise<string>;
export function resolveCodexControlPath(options: CodexControlRuntimeOptions & { homePath: string; sessionId: string }): Promise<string>;
export function assertCodexRunnerControlPath(controlPath: unknown, eventPath: string, options?: { uid?: number }): Promise<string>;
export function removeCodexControlSocket(path: string): Promise<boolean>;
export function sweepCodexControlSocketsForHome(options: Pick<CodexControlRuntimeOptions, "env" | "tmpRoot" | "uid"> & {
  homePath: string;
  liveSessionIds: Iterable<string>;
  now?: number;
}): Promise<number>;
export function sweepCodexControlSockets(options: {
  directories: string[];
  now?: number;
  minAgeMs?: number;
  protectedNames?: ReadonlySet<string>;
  probe?: (path: string) => Promise<"live" | "stale" | "unknown">;
  uid?: number;
}): Promise<number>;
