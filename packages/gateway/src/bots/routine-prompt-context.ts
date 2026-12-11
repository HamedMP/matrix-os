import { BOT_SYSTEM_PROMPT_TOKEN_BUDGET, BotSystemPromptError, estimatePromptTokens } from "./system-prompt.js";

type RoutineChatCounts = { active: number; paused: number; needsReview: number; pending: number; resolvedApproval: string | null };

export function formatRoutineChatContext(counts: RoutineChatCounts): string {
  const explanation = "\n\nCurrent Chat schedule state (read by Matrix from owner records):\n";
  const limitation = "\nThis describes stored state and does not authorize execution. Historical pending-approval messages are not current state. Do not claim a task still awaits approval unless pending is nonzero. resolvedApproval describes only the owner decision matched to this continuation; never call that approval pending. Active does not mean running now. Use Schedules for exact task details. Current broker permissions remain authoritative.";
  return explanation + JSON.stringify(counts) + limitation;
}

// At most 32 non-archived owner routines and 32 projected pending approvals.
export const ROUTINE_CHAT_CONTEXT_RESERVATION = formatRoutineChatContext({
  active: 32, paused: 32, needsReview: 32, pending: 32, resolvedApproval: "approved",
});

export const ROUTINE_OCCURRENCE_CONTEXT_SUFFIX = `\n\nCurrent routine phase (verified by Matrix for this run):\n`
  + "This turn executes one occurrence of an existing routine. Matrix checked its standing owner approval, active lifecycle, current execution lease and source binding for this run. Follow the current occurrence request; historical pending-approval messages do not describe its current phase. Do not propose or activate another routine.\n"
  + "This phase information does not grant any additional permission. Available tools and current broker authorization remain authoritative; writes and sends still require their own exact-action approval. Later revocation or cancellation still stops execution.";

/** Call only after the current durable routine/fire/source binding has been checked. */
export function withApprovedRoutineOccurrence(systemPrompt: string): string {
  const prompt = systemPrompt + ROUTINE_OCCURRENCE_CONTEXT_SUFFIX;
  if (estimatePromptTokens(prompt) > BOT_SYSTEM_PROMPT_TOKEN_BUDGET) throw new BotSystemPromptError("too_large");
  return prompt;
}
