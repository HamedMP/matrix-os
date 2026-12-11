import { botSavedAnswerRecovery, type BotInteraction, type BotTaskSummary, type ChatAgent, type ResolveBotInteractionRequest, type ResolveBotInteractionResponse } from "@matrix-os/contracts";
import { createContext, type ComponentProps } from "react";
import type { SavedBotProposal } from "./bot-setup-review.js";
import type { SavedBotConnectionAction } from "./BotConnectionRequest.js";

export interface BotMessageState {
  chatId: string;
  agentId: string;
  agentName?: string;
  settings?: { proposal: SavedBotProposal; agent: ChatAgent; save(): Promise<void> };
  connection?: ComponentProps<typeof SavedBotConnectionAction>;
  interactions: readonly BotInteraction[];
  interactionsFresh: boolean;
  tasks: readonly BotTaskSummary[];
  error: string;
  resolve: (interactionId: string, input: ResolveBotInteractionRequest) => Promise<ResolveBotInteractionResponse>;
  refresh: () => void;
}
export const BotMessageStateContext = createContext<BotMessageState | null>(null);

/** Bind only through persisted run identity, never a timestamp, name or last visible message. */
export function selectBotMessageBody(state: BotMessageState, runIds: readonly string[], unassigned: boolean) {
  const tasks = state.tasks.filter(task => task.chatId === state.chatId && task.agentId === state.agentId);
  const matches = (runId?: string) => unassigned ? !runId || !runIds.includes(runId) : !!runId && runIds.includes(runId);
  const now = new Date().toISOString();
  return {
    tasks: tasks.filter(task => matches(task.runId)),
    interactions: state.interactions.filter(interaction => interaction.chatId === state.chatId && interaction.agentId === state.agentId
      && (interaction.status === "pending" || interaction.status === "resolved" && botSavedAnswerRecovery(interaction, now) !== null)
      && matches(tasks.find(task => task.taskId === interaction.taskId)?.runId)),
  };
}
