/**
 * Projects one mapped ChatGPT conversation into the local-import record stream
 * (spec 2793 D2), so it publishes as a private imported Chat exactly like a
 * Codex or Claude transcript. Attachments the export does not carry become a
 * visible "not included" notice.
 */
import { createHash } from 'node:crypto';
import type { ChatGptImportedConversation } from '@matrix-os/contracts/growth';
import type { ImportProjection } from '@matrix-os/contracts/local-chat-import';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The export's conversation id when it is a UUID; otherwise a stable UUID derived from it. */
export function chatgptSourceUuid(sourceId: string): string {
  if (UUID.test(sourceId)) return sourceId.toLowerCase();
  const hex = createHash('sha256').update(`chatgpt:${sourceId}`).digest('hex');
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Harnesses whose conversations arrive as staged export archives (not local transcripts). */
export type ExportHarness = 'chatgpt' | 'claude_ai' | 'gemini';

export function projectChatGptConversation(conversation: ChatGptImportedConversation, harness: ExportHarness = 'chatgpt'): ImportProjection[] {
  const sessionId = chatgptSourceUuid(conversation.sourceId);
  return conversation.messages.map((message, index): ImportProjection => ({
    kind: 'message',
    conversation: { harness, sessionId },
    source: { line: index + 1, offset: index, end: index + 1, recordId: message.key, ...(message.createdAt ? { timestamp: message.createdAt } : {}) },
    messageKey: message.key,
    role: message.role,
    origin: message.role === 'user' ? 'human' : 'assistant',
    phase: 'final',
    blocks: [
      ...(message.text ? [{ kind: 'text' as const, text: message.text }] : []),
      ...Array.from({ length: Math.min(message.attachments, 20) }, () => ({ kind: 'media' as const, encoding: 'local' as const, data: 'chatgpt-export-attachment' })),
    ],
  }));
}
