import { createChatMemoryContextSource } from "../memory/context-builder.js";
import { createReplyResolver } from "./reply-reference.js";
import { createBotSelectedChatReader } from "./bot-selected-chat.js";
import { CanonicalChatOrchestrator } from "./orchestrator.js";
import { ChatAgentStore } from "./agent-store.js";
import { ChatAgentContext, ChatAgentContextError } from "./agent-context.js";
import { createChatAgentRecipeResolver, discoverChatAgentRecipeSkillsRoot } from "./agent-recipe.js";
import { listServices } from "../integrations/registry.js";
import type { ChatRepository } from "./repository.js";
import { hasGoogleContextMarker, lockGoogleContexts } from "../google-data/runtime/contexts-schema.js";
import { boundedProvenanceTransaction } from "../google-data/provenance/transaction.js";
import type { HarnessSettingsSnapshotReader } from "./provider-catalog.js";
import { createChatRunAccountProof } from "./run-account-proof.js";
import { createChatAccountSwitchBinding } from "./account-switch-binding.js";
import { createChatAccountSwitchExecutor } from "./account-switch-executor.js";
import { ChatForkRepository } from "./fork-repository.js";
import { ChatDefaultsRepository } from "./chat-defaults-repository.js";
import { createCommitMessageDrafter, type CommitMessageDrafterDependencies } from "./commit-message-draft.js";
import { withClaudeProfileAccounts } from "./account-switch-claude-profile.js";
import type { ClaudeProfileConsumer } from "./claude-profile-launch.js";

/** Agent configuration shares the canonical database lock lifecycle; it owns no pool. */
export async function createCanonicalChatRuntime(options: Omit<ConstructorParameters<typeof CanonicalChatOrchestrator>[0], "agentContext"> & {
  repository: ChatRepository;
  homePath: string;
  recipeSkillsRoot?: string;
  enabled?: () => boolean;
  drives?: ConstructorParameters<typeof ChatAgentContext>[0]["drives"];
  assertChatReferenceAllowed?: ConstructorParameters<typeof ChatAgentContext>[0]["assertChatReferenceAllowed"];
  admitJevWorkflow?: ConstructorParameters<typeof ChatAgentContext>[0]["admitJevWorkflow"];
  /** Created by the caller when bots need the store before the runtime exists. */
  agents?: ChatAgentStore;
  botChats?: ConstructorParameters<typeof ChatAgentContext>[0]["botChats"];
  /** Saved harness routes: the source of each run's proven account (5.5 mid-task switch). */
  harnessSettings?: HarnessSettingsSnapshotReader;
  /** Source control's commit message drafts; without it no drafter is offered. */
  commitMessageDraft?: Pick<CommitMessageDrafterDependencies, "providers" | "fundedCredentialProvider" | "fundedAdmission" | "claude" | "codex">;
  /** Per-account Claude profiles (ENG-771). Production passes nothing until WS-15's binding and mount land. */
  claudeProfiles?: ClaudeProfileConsumer | null;
}) {
  const recipes = createChatAgentRecipeResolver({
    skillsRoot: await discoverChatAgentRecipeSkillsRoot({ skillsRoot: options.recipeSkillsRoot }),
    homePath: options.homePath,
    services: listServices().map(({ id, name }) => ({ id, name })),
  });
  const agents = options.agents ?? new ChatAgentStore({ homePath: options.homePath, db: options.repository.kysely });
  if (!options.agents) await agents.bootstrap();
  const memory = createChatMemoryContextSource(options.repository.kysely as never);
  const context = new ChatAgentContext({
    selectedChats: createBotSelectedChatReader(options.repository),
    repository: options.repository, agents, recipes, enabled: options.enabled ?? (() => true),
    admitJevWorkflow: options.admitJevWorkflow,
    drives: options.drives,
    assertChatReferenceAllowed: options.assertChatReferenceAllowed,
    modelHistory: options.modelHistory,
    readOrdinaryReference: (owner, chatId, read) => options.repository.withTransaction(repository =>
      boundedProvenanceTransaction(repository.kysely, async tx => {
        await lockGoogleContexts(tx);
        if (await hasGoogleContextMarker(tx, owner.ownerId, chatId)) throw new ChatAgentContextError("context_unavailable");
        return read(repository);
      })),
    ...(options.botChats ? { botChats: options.botChats } : {}),
    memory,
    replyResolver: createReplyResolver(options.repository.kysely as never),
  });
  const settingsAccounts = options.harnessSettings ? createChatRunAccountProof(options.harnessSettings) : undefined;
  const claudeProfiles = options.claudeProfiles ?? null;
  const runAccounts = settingsAccounts && claudeProfiles ? withClaudeProfileAccounts(settingsAccounts, claudeProfiles) : settingsAccounts;
  const runtimeSlot = options.runtimeSlot ?? (process.env.MATRIX_RUNTIME_SLOT || "primary");
  const fork = new ChatForkRepository(options.repository);
  let orchestrator: CanonicalChatOrchestrator | undefined;
  // Without a proof source no run has a proven account, so no executor is ever offered.
  const accountSwitch = createChatAccountSwitchBinding({ repository: options.repository,
    ...(runAccounts ? { executorFor: (owner, source) => createChatAccountSwitchExecutor({
      db: options.repository.kysely, fork, catalog: options.catalog, accounts: runAccounts, runtimeSlot, claudeProfiles,
      admitTurn: (...args) => orchestrator!.admitTurn(...args),
    }, owner, source) } : {}) });
  orchestrator = new CanonicalChatOrchestrator({ ...options, agentContext: context, accountLimits: accountSwitch.sink,
    ...(runAccounts ? { runAccounts } : {}), runtimeSlot });
  const commitMessageDrafter = options.commitMessageDraft ? createCommitMessageDrafter({ ...options.commitMessageDraft,
    homePath: options.homePath, chatDefaults: new ChatDefaultsRepository(options.repository.kysely as never), catalog: options.catalog,
  }) : null;
  return {
    agents, recipes, context, recordMemoryUsage: memory.recordUsage, closeMemoryUsage: memory.close, accountSwitch, orchestrator,
    commitMessageDrafter,
  };
}
