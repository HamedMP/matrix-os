import { ChatFollowUpSuggestionPartSchema, chatMessageContentParts, type CanonicalChatMessagePart } from "@matrix-os/contracts";
import { z } from "zod/v4";
import { promptFor } from "./orchestration-input.js";
import type { AdmittedTurn } from "./repository.js";
import { redactAssistantCredentials } from "./safe-activity-projection.js";

const actions = ["next", "explain", "draft", "summarize", "checklist", "compare", "review"] as const;
const languages = ["en", "zh-Hans", "zh-Hant", "ja", "es"] as const;
const topicLimit = 100;
const selectorSchema = z.strictObject({
  language: z.enum(languages),
  action: z.enum(actions),
  topic: z.string().trim().min(1).max(topicLimit)
    .refine(text => !/[<>“”「」«»\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)).optional(),
});

const templates: Record<(typeof languages)[number], Record<(typeof actions)[number], string> & {
  focus: (topic: string) => string;
}> = {
  en: {
    next: "What should I do next?",
    explain: "Explain this in more detail.",
    draft: "Draft this for me.",
    summarize: "Summarize the key points.",
    checklist: "List the steps I should follow.",
    compare: "Can you compare any available options?",
    review: "Review this and flag anything I missed.",
    focus: topic => ` Use “${topic}” as context.`,
  },
  "zh-Hans": {
    next: "我接下来该做什么？",
    explain: "请再详细解释一下。",
    draft: "请帮我起草一份。",
    summarize: "请总结一下重点。",
    checklist: "请列出具体步骤。",
    compare: "如果有多个选项，请比较一下。",
    review: "请帮我检查一下，指出遗漏。",
    focus: topic => `请结合“${topic}”继续。`,
  },
  "zh-Hant": {
    next: "我接下來該做什麼？",
    explain: "請再詳細解釋一下。",
    draft: "請幫我起草一份。",
    summarize: "請總結一下重點。",
    checklist: "請列出具體步驟。",
    compare: "如果有多個選項，請比較一下。",
    review: "請幫我檢查一下，指出遺漏。",
    focus: topic => `請結合「${topic}」繼續。`,
  },
  ja: {
    next: "次に何をすればよいですか？",
    explain: "もう少し詳しく説明してください。",
    draft: "下書きを作ってください。",
    summarize: "要点をまとめてください。",
    checklist: "手順を教えてください。",
    compare: "選択肢があれば比較してください。",
    review: "確認して、抜けている点を教えてください。",
    focus: topic => `「${topic}」を前提にお願いします。`,
  },
  es: {
    next: "¿Qué debería hacer a continuación?",
    explain: "Explícamelo con más detalle.",
    draft: "Prepara un borrador.",
    summarize: "Resume los puntos principales.",
    checklist: "Enumera los pasos que debo seguir.",
    compare: "Compara las opciones disponibles, si las hay.",
    review: "Revísalo e indica qué me falta.",
    focus: topic => ` Ten en cuenta «${topic}» al responder.`,
  },
};

const FOLLOW_UP_GUIDANCE = [
  "Matrix Chat can show an optional editable draft for the user's next message.",
  'When the reply makes a useful follow-up apparent, finish the normal reply and append a blank line and one comment such as <!-- matrix-chat-follow-up: {"language":"en","action":"draft"} -->.',
  `Choose exactly one action (${actions.join(", ")}) and the user's language (${languages.join(", ")}). The composer renders the wording. Do not write the draft yourself.`,
  `Optionally add "topic" with one complete sentence of up to ${topicLimit} characters copied verbatim, including punctuation, from the current user request. Omit the field when there is no useful short sentence. Do not use examples, inferred details, credentials or output from the assistant.`,
  "Omit the comment when there is no useful continuation, the language is unsupported, or the user requests an exact, code-only, or machine-readable response. Follow the user's output format first.",
].join("\n");

function hasQuotedTopic(text: string, topic: string, language: (typeof languages)[number]): boolean {
  if (!text.includes(topic)) return false;
  // Preserve qualifiers such as device or software variants within the quote.
  for (const { segment } of new Intl.Segmenter(language, { granularity: "sentence" }).segment(text)) {
    if (segment.trim() === topic) return true;
  }
  return false;
}

export function renderGroundedChatFollowUp(candidate: unknown, userParts: CanonicalChatMessagePart[]): string | undefined {
  const selected = selectorSchema.safeParse(candidate);
  if (!selected.success) return undefined;
  const { language, action, topic } = selected.data;
  if (topic && !userParts.some(part => part.type === "text" && hasQuotedTopic(part.text, topic, language))) return undefined;
  const template = templates[language];
  const text = template[action] + (topic ? template.focus(topic) : "");
  if (redactAssistantCredentials(text) !== text) return undefined;
  const part = ChatFollowUpSuggestionPartSchema.safeParse({ type: "follow_up_suggestion", text });
  return part.success ? part.data.text : undefined;
}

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
