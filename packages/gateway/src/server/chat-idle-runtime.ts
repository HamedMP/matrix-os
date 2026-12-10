import { terminalTasksUnderPressure } from "@matrix-os/terminal-runtime/user-systemd-capacity";
import { withCanonicalIdleChat } from "../chat/idle-runtime-admission.js";
import type { ChatRepository } from "../chat/repository.js";
import { createChatIdleReaper } from "../coding-agents/chat-idle-reaper.js";
import { createCodexControlClient } from "../coding-agents/codex-control-client.js";
import type { CodexEventBridge } from "../coding-agents/codex-event-bridge.js";

type ReaperOptions = Parameters<typeof createChatIdleReaper>[0];

export function createGatewayChatIdleReaper(options: {
  repository: ChatRepository;
  homePath: string;
  sessions?: ReaperOptions["sessions"] | null;
  terminalRuntime: ReaperOptions["terminalRuntime"];
  backgroundRuntime?: ReaperOptions["backgroundRuntime"];
  threads?: ReaperOptions["threads"] | null;
  bridge?: Pick<CodexEventBridge, "unwatch"> | null;
}) {
  const { repository, homePath, sessions, threads, bridge, terminalRuntime, backgroundRuntime } = options;
  if (!sessions || !threads || !bridge) return null;
  const uid = process.getuid?.();
  return createChatIdleReaper({
    sessions, threads, terminalRuntime, backgroundRuntime,
    unwatch: sessionId => bridge.unwatch(sessionId),
    control: createCodexControlClient({ homePath }),
    admitCanonical: (identity, reclaim) => withCanonicalIdleChat(repository.kysely, identity, reclaim),
    underPressure: () => terminalTasksUnderPressure(
      `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/matrix.slice/matrix-terminal.slice`,
    ),
  });
}
