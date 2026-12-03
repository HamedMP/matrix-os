import { CHAT_FOLLOW_UP_MAX_LENGTH, chatMessageContentParts } from "@matrix-os/contracts";
import { promptFor } from "./orchestration-input.js";
import type { AdmittedTurn } from "./repository.js";

const FOLLOW_UP_GUIDANCE = [
  "Matrix Chat can show an optional editable draft for the user's next message.",
  'When the current reply makes one specific, useful follow-up apparent, finish the normal reply and append a blank line followed by exactly one comment: <!-- matrix-chat-follow-up: "Draft text" -->',
  `Replace the example with one JSON string on the same line. Write plain text as the user, in the user's language, using at most ${CHAT_FOLLOW_UP_MAX_LENGTH} characters. Escape line breaks in JSON. Do not include markup, credentials, or invented details.`,
  "Omit the comment when no useful next message is apparent or the user requests an exact, code-only, or machine-readable response. Follow the user's output format first.",
].join("\n");

type ChatFollowUpPrompt = { text: string; followUpSuggestions: true };
export type ChatProviderPromptOverride = string | ChatFollowUpPrompt;

export function chatFollowUpPromptOverride({ chat, message, run }: AdmittedTurn): ChatFollowUpPrompt | undefined {
  const { context } = run;
  if (chat.chat.ownerScope.type !== "personal" || chat.chat.collaboration?.mode === "shared"
    || run.interactionMode !== "default" || run.driverKind === "matrix_bot" || run.executionRoot?.kind === "bot_workspace"
    || context?.projectSetupDraft || context?.routineCreation || context?.agent || context?.chats.length || context?.drives?.length) {
    return undefined;
  }
  const firstText = message.parts.find(part => part.type === "text")?.text.trimStart();
  if (!firstText || firstText.startsWith("/") || message.parts.some(part => part.type === "invocation_reference")) {
    return undefined;
  }
  return { text: `${FOLLOW_UP_GUIDANCE}\n\nCurrent user request:\n${promptFor(chatMessageContentParts(message.parts))}`, followUpSuggestions: true };
}
