/**
 * ChatGPT export import (spec 2793 D2, R-IMP-1, R-IMP-3; Figma 81.10
 * `3210:185006`). Pure mapping from one entry of the export's
 * `conversations.json` to the visible conversation: the branch that ends at
 * `current_node`, user and assistant text only. Hidden system context, tool
 * traffic and model reasoning never become Chat prose.
 */

/** Hard limits for an uploaded export (R-IMP-3, security architecture). */
export const CHATGPT_EXPORT_LIMITS = {
  /** Compressed upload size. */
  maxArchiveBytes: 2 * 1024 ** 3,
  /** Total inflated bytes: at most 20x the archive (real JSON exports compress 10-15x) and never past 4 GiB. */
  maxInflateRatio: 20,
  maxInflatedBytes: 4 * 1024 ** 3,
  maxEntries: 100_000,
  maxConversations: 10_000,
  /** One conversation's JSON text. */
  maxConversationBytes: 64 * 1024 * 1024,
  /** Nodes in one conversation's mapping, and messages kept from its branch. */
  maxNodes: 50_000,
  maxMessages: 20_000,
  maxTitleChars: 200,
} as const;

export type ChatGptExportErrorCode = "import_too_large" | "import_invalid_archive";

export class ChatGptExportError extends Error {
  constructor(readonly code: ChatGptExportErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ChatGptExportError";
  }
}

export interface ChatGptImportedMessage {
  /** The export's node id: stable across re-exports of the same conversation. */
  key: string;
  role: "user" | "assistant";
  text: string;
  createdAt?: string;
  /** Images or files the export references but does not carry. */
  attachments: number;
}

export interface ChatGptImportedConversation {
  sourceId: string;
  title: string;
  createdAt?: string;
  updatedAt?: string;
  messages: ChatGptImportedMessage[];
  /** Messages present in the branch but not shown (hidden, tool, reasoning). */
  skipped: number;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});
const text = (value: unknown, max = 256): string | undefined =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined;

function isoFromEpochSeconds(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 32_503_680_000) return undefined;
  return new Date(Math.round(value * 1000)).toISOString();
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Text and attachment count for one message, or null when it is not shown in Chat. */
function visibleContent(message: Json): { text: string; attachments: number } | null {
  const content = object(message.content);
  const type = content.content_type;
  if (type === "text" || type === "multimodal_text") {
    const parts = Array.isArray(content.parts) ? content.parts : [];
    const strings: string[] = [];
    let attachments = 0;
    for (const part of parts) {
      if (typeof part === "string") strings.push(part);
      else if (part && typeof part === "object") attachments += 1;
    }
    return { text: strings.join("\n\n"), attachments };
  }
  if (type === "code" && typeof content.text === "string") {
    const language = text(content.language, 40) ?? "";
    return { text: `\`\`\`${language === "unknown" ? "" : language}\n${content.text}\n\`\`\``, attachments: 0 };
  }
  return null;
}

/**
 * Maps one `conversations.json` entry. Throws `import_invalid_archive` for an
 * entry without a usable identity or with a broken branch (a cycle, a missing
 * parent, or more nodes than the limit).
 */
export function mapChatGptConversation(raw: unknown): ChatGptImportedConversation {
  const conversation = object(raw);
  const sourceId = text(conversation.conversation_id, 128) ?? text(conversation.id, 128);
  if (!sourceId || !SAFE_ID.test(sourceId)) throw new ChatGptExportError("import_invalid_archive", "conversation id");
  const mapping = object(conversation.mapping);
  const nodeIds = Object.keys(mapping);
  if (nodeIds.length > CHATGPT_EXPORT_LIMITS.maxNodes) throw new ChatGptExportError("import_too_large", "conversation nodes");

  // The visible branch: walk from current_node to the root, then reverse.
  const chain: Json[] = [];
  const seen = new Set<string>();
  let cursor = text(conversation.current_node, 128);
  while (cursor) {
    if (seen.has(cursor)) throw new ChatGptExportError("import_invalid_archive", "branch cycle");
    seen.add(cursor);
    const node = mapping[cursor];
    if (!node || typeof node !== "object") throw new ChatGptExportError("import_invalid_archive", "missing node");
    chain.push(node as Json);
    cursor = text((node as Json).parent, 128);
  }
  chain.reverse();

  const messages: ChatGptImportedMessage[] = [];
  let skipped = 0;
  for (const node of chain) {
    const message = object(node.message);
    if (Object.keys(message).length === 0) continue;
    const role = object(message.author).role;
    const metadata = object(message.metadata);
    const hidden = metadata.is_visually_hidden_from_conversation === true
      || (role === "assistant" && message.recipient !== undefined && message.recipient !== "all");
    const content = role === "user" || role === "assistant" ? visibleContent(message) : null;
    if (hidden || !content || (!content.text.trim() && content.attachments === 0)) {
      skipped += 1;
      continue;
    }
    if (messages.length >= CHATGPT_EXPORT_LIMITS.maxMessages) throw new ChatGptExportError("import_too_large", "conversation messages");
    const key = text(node.id, 128) ?? text(message.id, 128);
    if (!key) throw new ChatGptExportError("import_invalid_archive", "message id");
    const createdAt = isoFromEpochSeconds(message.create_time);
    messages.push({ key, role: role as "user" | "assistant", text: content.text, attachments: content.attachments, ...(createdAt ? { createdAt } : {}) });
  }

  const rawTitle = typeof conversation.title === "string" ? conversation.title.trim() : "";
  const title = rawTitle ? rawTitle.slice(0, CHATGPT_EXPORT_LIMITS.maxTitleChars) : "Imported ChatGPT conversation";
  const createdAt = isoFromEpochSeconds(conversation.create_time);
  const updatedAt = isoFromEpochSeconds(conversation.update_time);
  return { sourceId, title, messages, skipped, ...(createdAt ? { createdAt } : {}), ...(updatedAt ? { updatedAt } : {}) };
}
