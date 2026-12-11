import { BOT_CONNECTION_REQUEST_ACTIVITY_ID, BOT_SETTINGS_PROPOSAL_ACTIVITY_ID, BotSavedSettingsPatchSchema, type BotSavedSettingsPatch, type CanonicalChatDetailResponse } from "@matrix-os/contracts";

export interface BotSetupReview {
  chatId: string;
  settingsRunId?: string;
  connectionRunId?: string;
}

/** Legacy activity markers trigger a structured read of completed direct Bot suggestions. */
export function botSetupReview(detail: CanonicalChatDetailResponse | null | undefined): BotSetupReview | undefined {
  if (!detail) return;
  const { chat, projectId } = detail.record;
  if (chat.ownerScope.type !== "personal" || chat.lifecycle !== "active" || chat.collaboration || projectId) return;
  const completed = new Set(detail.runs.filter(run => run.chatId === chat.id && run.driverKind === "matrix_bot"
    && run.instanceId === "matrix_bot_default" && run.status === "completed").map(run => run.id));
  const review: BotSetupReview = { chatId: chat.id };
  for (const activity of detail.activities) {
    if (activity.chatId !== chat.id || !completed.has(activity.runId) || activity.type !== "agent.activity") continue;
    if (activity.activityId === BOT_SETTINGS_PROPOSAL_ACTIVITY_ID) review.settingsRunId = activity.runId;
    if (activity.activityId === BOT_CONNECTION_REQUEST_ACTIVITY_ID) review.connectionRunId = activity.runId;
  }
  return review.settingsRunId || review.connectionRunId ? review : undefined;
}

export type AgentProfilePatch = Omit<BotSavedSettingsPatch, "slackReviewPolicy">;

export interface SavedBotProposal {
  agentId: string;
  chatId: string;
  runId: string;
  proposalId: string;
  revision: number;
  patch: AgentProfilePatch;
}

export function savedBotProposals(detail: CanonicalChatDetailResponse, chatId: string, agentId: string): SavedBotProposal[] {
  const { chat } = detail.record;
  if (chat.id !== chatId || chat.ownerScope.type !== "personal" || chat.lifecycle !== "active" || chat.collaboration || detail.record.projectId) return [];
  const ownerId = chat.ownerScope.ownerId;
  const completed = new Set(detail.runs.filter(run => run.chatId === chatId && run.driverKind === "matrix_bot"
    && run.status === "completed" && run.instanceId === "matrix_bot_default").map(run => run.id));
  return detail.activities.flatMap(activity => {
    if (activity.type !== "bot.draft.proposed" || activity.chatId !== chatId || activity.sessionId !== agentId || !completed.has(activity.runId)) return [];
    const run = detail.runs.find(candidate => candidate.id === activity.runId);
    const turn = detail.turns.find(candidate => candidate.chatId === chatId && candidate.id === run?.turnId);
    if (!detail.messages.some(message => message.id === turn?.inputMessageId && message.chatId === chatId && message.state === "committed"
      && message.role === "user" && message.actorId === ownerId)) return [];
    const patch = BotSavedSettingsPatchSchema.safeParse(activity.patch);
    if (!patch.success || activity.baseDraftRevision < 1) return [];
    const { slackReviewPolicy, ...fields } = patch.data;
    if (slackReviewPolicy !== undefined) return [];
    return [{ agentId, chatId, runId: activity.runId, proposalId: activity.proposalId, revision: activity.baseDraftRevision, patch: fields }];
  });
}
