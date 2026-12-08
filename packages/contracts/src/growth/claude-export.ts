/**
 * Claude export import (spec 2793 R-IMP-1; Figma 81.10 `3210:185006`). Pure
 * mapping from one entry of a Claude account export's `conversations.json`
 * (Settings › Privacy › Export data) to the visible conversation: human and
 * assistant text in order. Tool calls, thinking and file contents never become
 * Chat prose; attachments are counted so the Chat can say they were not
 * included.
 */
import { CHATGPT_EXPORT_LIMITS, ChatGptExportError, type ChatGptImportedConversation, type ChatGptImportedMessage } from "#growth/chatgpt-export";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function iso(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

/** Visible text: the `content` text blocks when present, otherwise the legacy `text` field. */
function visibleText(message: Json): string {
  const content = Array.isArray(message.content) ? message.content : [];
  const blocks = content.map(object).filter((block) => block.type === "text" && typeof block.text === "string").map((block) => block.text as string);
  if (blocks.length > 0) return blocks.join("\n\n");
  return typeof message.text === "string" ? message.text : "";
}

/**
 * Maps one Claude `conversations.json` entry. Throws `import_invalid_archive`
 * without a usable conversation id and `import_too_large` past the message cap.
 */
export function mapClaudeConversation(raw: unknown): ChatGptImportedConversation {
  const conversation = object(raw);
  const sourceId = typeof conversation.uuid === "string" ? conversation.uuid : undefined;
  if (!sourceId || !SAFE_ID.test(sourceId)) throw new ChatGptExportError("import_invalid_archive", "conversation id");
  const rawMessages = Array.isArray(conversation.chat_messages) ? conversation.chat_messages : [];
  if (rawMessages.length > CHATGPT_EXPORT_LIMITS.maxNodes) throw new ChatGptExportError("import_too_large", "conversation messages");
  const messages: ChatGptImportedMessage[] = [];
  let skipped = 0;
  for (const value of rawMessages) {
    const message = object(value);
    const role = message.sender === "human" ? "user" : message.sender === "assistant" ? "assistant" : null;
    const text = visibleText(message);
    const attachments = (Array.isArray(message.attachments) ? message.attachments.length : 0) + (Array.isArray(message.files) ? message.files.length : 0);
    if (!role || (!text.trim() && attachments === 0)) {
      skipped += 1;
      continue;
    }
    if (messages.length >= CHATGPT_EXPORT_LIMITS.maxMessages) throw new ChatGptExportError("import_too_large", "conversation messages");
    const key = typeof message.uuid === "string" && SAFE_ID.test(message.uuid) ? message.uuid : undefined;
    if (!key) throw new ChatGptExportError("import_invalid_archive", "message id");
    const createdAt = iso(message.created_at);
    messages.push({ key, role, text, attachments: Math.min(attachments, 1_000), ...(createdAt ? { createdAt } : {}) });
  }
  const rawTitle = typeof conversation.name === "string" ? conversation.name.trim() : "";
  const title = rawTitle ? rawTitle.slice(0, CHATGPT_EXPORT_LIMITS.maxTitleChars) : "Imported Claude conversation";
  const createdAt = iso(conversation.created_at);
  const updatedAt = iso(conversation.updated_at);
  return { sourceId, title, messages, skipped, ...(createdAt ? { createdAt } : {}), ...(updatedAt ? { updatedAt } : {}) };
}
