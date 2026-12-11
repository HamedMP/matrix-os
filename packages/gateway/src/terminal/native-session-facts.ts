import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import type { TerminalRef } from "@matrix-os/contracts";
import { TerminalNativeSessionObservationSchema } from "../coding-agents/terminal-launch-protocol.mjs";

export type TerminalNativeSessionKey = TerminalRef & { ownerId: string; computerId: string; incarnation: string };
export type TerminalNativeSessionFacts = {
  harness: "claude" | "codex" | "opencode";
  nativeSessionId: string;
  cwd: string;
  /** Private provider metadata locator. Never serialized as terminal facts. */
  transcriptPath?: string;
};
export type TerminalNativeSessionFactsReader = (key: TerminalNativeSessionKey) => Promise<TerminalNativeSessionFacts | null>;

/** Revalidate the hook directory against the owner root before returning a resume command. */
export async function claudeNativeSessionFacts(input: unknown, homePath: string): Promise<TerminalNativeSessionFacts | null> {
  const parsed = TerminalNativeSessionObservationSchema.safeParse(input);
  if (!parsed.success) return null;
  const home = await realpath(homePath);
  try {
    const cwd = await realpath(parsed.data.cwd);
    const path = relative(home, cwd);
    if (isAbsolute(path) || path === ".." || path.startsWith(".." + sep) || /[\u0000-\u001f]/u.test(path) || !(await stat(cwd)).isDirectory()) return null;
    const { nativeSessionId, transcriptPath } = parsed.data;
    return { harness: "claude", nativeSessionId, cwd: path, ...(transcriptPath ? { transcriptPath } : {}) };
  } catch (error) {
    if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES"].includes(String(error.code))) return null;
    throw error;
  }
}
