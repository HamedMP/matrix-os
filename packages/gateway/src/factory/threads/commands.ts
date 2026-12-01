/**
 * Member slash commands and answers (spec 2730 "Talking to employees" 2).
 * Only project members reach this module; the thread service stores a
 * non-member's `/stop` as information and never calls it. `/approve` answers
 * the newest open approval; any other open question is answered by the first
 * member reply after it, in any channel (`UPDATE … WHERE status = 'open'`).
 */
import { FactoryError, factoryErrorCopy, type FactoryCommandName, type ThreadChannel } from "@matrix-os/contracts/factory";
import type { FactoryRepository, MessageRow, QuestionRow, ThreadRow } from "../store/repository.js";
import type { ThreadCoordinatorPort } from "./types.js";

export interface CommandContext {
  store: FactoryRepository;
  coordinator: () => ThreadCoordinatorPort | null;
  log: (message: string, error?: unknown) => void;
}

export const NO_RUN_COMMAND_REPLY = "Commands work in a run's thread. Message the employee there, or use /status on a run.";
export const ALREADY_ANSWERED_REPLY = factoryErrorCopy("already_answered");

/** Apply a member command to the thread's run; returns the reply to post, if any. */
export async function applyMemberCommand(context: CommandContext, input: {
  thread: ThreadRow;
  message: MessageRow;
  command: FactoryCommandName;
  note?: string;
  channel: ThreadChannel;
}): Promise<string | null> {
  const runId = input.thread.run_id;
  if (!runId) return NO_RUN_COMMAND_REPLY;
  if (input.command === "approve") {
    const answered = await answerApproval(context, runId, input.message, input.note);
    if (answered === "answered") return null;
    if (answered === "already_answered") return ALREADY_ANSWERED_REPLY;
  }
  const coordinator = context.coordinator();
  if (!coordinator) throw new FactoryError("factory_unavailable", 503);
  const result = await coordinator.applyCommand(runId, input.command, { actor: input.message.author, member: true, channel: input.channel, replyToMessageId: input.message.id }, input.note);
  return result.reply;
}

async function answerApproval(context: CommandContext, runId: string, message: MessageRow, note?: string): Promise<"answered" | "already_answered" | "none"> {
  const open = (await context.store.listQuestions(runId, { openOnly: true })).filter((question) => question.kind === "approve");
  const question = open.at(-1);
  if (!question) return "none";
  const result = await context.store.answerQuestion(question.id, {
    answer: note ? `approved: ${note}` : "approved", via: message.channel as ThreadChannel, by: message.author,
  });
  if (!result.ok) return result.code === "already_answered" ? "already_answered" : "none";
  await notifyAnswered(context, result.question);
  return "answered";
}

export type AnswerOutcome =
  | { kind: "answered"; question: QuestionRow }
  | { kind: "already_answered"; question: QuestionRow }
  | { kind: "none" };

/**
 * Treat a member's plain message as the answer to an open question: the one
 * named by `questionId`, else the oldest open `answer` question on the run.
 * Runs on the caller's store so the answer and the message commit together;
 * the caller notifies the coordinator after commit (`notifyAnswered`).
 */
export async function answerFromMessage(store: FactoryRepository, input: {
  thread: ThreadRow;
  message: Pick<MessageRow, "author" | "body" | "channel">;
  questionId?: string;
}): Promise<AnswerOutcome> {
  const runId = input.thread.run_id;
  if (!runId) return { kind: "none" };
  let target: QuestionRow | undefined;
  if (input.questionId) {
    target = await store.getQuestion(input.questionId);
    if (!target || target.run_id !== runId) return { kind: "none" };
  } else {
    target = (await store.listQuestions(runId, { openOnly: true })).find((question) => question.kind === "answer");
    if (!target) return { kind: "none" };
  }
  const result = await store.answerQuestion(target.id, {
    answer: input.message.body, via: input.message.channel as ThreadChannel, by: input.message.author,
  });
  if (result.ok) return { kind: "answered", question: result.question };
  if (result.code === "already_answered" && result.question) return { kind: "already_answered", question: result.question };
  return { kind: "none" };
}

export async function notifyAnswered(context: CommandContext, question: QuestionRow): Promise<void> {
  const coordinator = context.coordinator();
  if (!coordinator?.onQuestionAnswered) return;
  try {
    await coordinator.onQuestionAnswered(question);
  } catch (error) {
    // The answer is committed; the coordinator's reconcile tick picks it up.
    context.log("coordinator did not take the answer yet", error);
  }
}
