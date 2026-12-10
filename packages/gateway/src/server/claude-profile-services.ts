import type { Kysely } from "kysely";
import { ClaudePoolBindingRepository } from "../ai-accounts/claude-pool-binding-repository.js";
import { createClaudePoolProfileResolver } from "../ai-accounts/claude-profile-resolver.js";
import { buildAgentRuntimeEnvironment } from "../agent-launcher.js";
import { readChatSwitchSourceRun } from "../chat/account-switch-run.js";
import { createClaudeProfileConsumer } from "../chat/claude-profile-launch.js";
import type { ChatDatabase } from "../chat/database.js";

/** One private binding reader for admission, continuation and the pre-spawn account recheck. */
export function createGatewayClaudeProfileServices(options: {
  ownerId: string | null | undefined;
  machineId: string | undefined;
  runtimeSlot: string | undefined;
  homePath: string;
  ownerDb: Kysely<unknown> | null;
  chatDb: Kysely<ChatDatabase>;
  isEnabled: () => Promise<boolean>;
  runCommand?: Parameters<typeof createClaudePoolProfileResolver>[0]["runCommand"];
}) {
  const { ownerId, machineId, runtimeSlot, homePath, ownerDb, chatDb } = options;
  if (!ownerId || !machineId || !runtimeSlot || !ownerDb) return null;
  const runtime = { ownerId, machineId, runtimeSlot };
  const repository = new ClaudePoolBindingRepository(ownerDb, runtime, homePath);
  const readBinding = async (instanceId: string) => await options.isEnabled() ? repository.readBinding(instanceId) : null;
  const resolver = createClaudePoolProfileResolver({
    runtime, readBinding, cwd: homePath, executable: "claude",
    environment: buildAgentRuntimeEnvironment(homePath), runCommand: options.runCommand,
  });
  return createClaudeProfileConsumer({
    enabled: true, resolver, runtime, readBinding,
    readRunAdmission: (owner, chatId, runId) => readChatSwitchSourceRun(chatDb, owner, chatId, runId),
  });
}
