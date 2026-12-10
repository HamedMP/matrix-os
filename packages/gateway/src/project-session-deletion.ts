import { unlink } from "node:fs/promises";
import { join } from "node:path";
import type { WorkspaceSession } from "./agent-session-manager.js";
import { codexProviderControlPath, type CodexControlPathOptions } from "./coding-agents/codex-control-client.js";
import { CodexControlPathUnavailable, removeCodexControlSocket } from "./coding-agents/codex-control-path.mjs";

/** Only derived OS-owned paths are removed; persisted transcriptPath is never trusted. */
export async function deleteProjectSessionFiles(
  homePath: string, session: WorkspaceSession, controlPath: CodexControlPathOptions = {},
): Promise<void> {
  for (const path of [
    join(homePath, "system", "session-output", `${session.id}.jsonl`),
    join(homePath, "system", "coding-agents", "provider-events", `${session.id}.jsonl`),
    join(homePath, "system", "sessions", `${session.id}.json`),
  ]) {
    await unlink(path).catch((error: unknown) => {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    });
  }
  // A runner that exits removes its own control socket; this covers one that was killed.
  if (!/^sess_[A-Za-z0-9_-]{1,128}$/.test(session.id)) return;
  let socketPath: string;
  try {
    socketPath = await codexProviderControlPath(homePath, session.id, controlPath);
  } catch (error: unknown) {
    // No usable runtime directory means no socket was ever created there.
    if (error instanceof CodexControlPathUnavailable) return;
    throw error;
  }
  await removeCodexControlSocket(socketPath);
}
