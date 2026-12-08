/**
 * Reads a staged ChatGPT export (spec 2793 D2): finds `conversations.json`
 * (or the split `conversations-NNN.json` files) in the archive and yields one
 * mapped conversation at a time. The JSON array is split as it streams, so
 * only one conversation's text is held in memory, and each carries a source
 * hash so a re-import of an unchanged conversation can be skipped.
 */
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import {
  CHATGPT_EXPORT_LIMITS, ChatGptExportError, mapChatGptConversation, type ChatGptImportedConversation,
} from '@matrix-os/contracts/growth';
import { openZipArchive, type ZipLimits } from './zip-reader.js';

export interface ChatGptExportConversation extends ChatGptImportedConversation {
  /** sha256 of the mapped conversation: unchanged on re-export, different after new messages. */
  sourceHash: string;
}

export interface ReadChatGptExportOptions {
  /** Stop between conversations (cancel). */
  signal?: AbortSignal;
  limits?: Partial<ZipLimits> & { maxConversations?: number; maxConversationBytes?: number };
}

const CONVERSATION_FILE = /^(?:[^/]+\/)?conversations(?:-\d{1,4})?\.json$/;

/**
 * Splits a streamed top-level JSON array into its elements' text. Tracks
 * strings and escapes so brackets inside text do not count.
 */
export async function* splitJsonArray(stream: Readable, maxElementBytes: number): AsyncGenerator<string> {
  const decoder = new StringDecoder('utf8');
  let started = false;
  let finished = false;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let pieces: string[] = [];
  let pieceBytes = 0;
  for await (const chunk of stream) {
    const textChunk = decoder.write(chunk as Buffer);
    let elementStart = depth > 0 ? 0 : -1;
    for (let index = 0; index < textChunk.length; index += 1) {
      const char = textChunk[index]!;
      if (finished) {
        if (!/\s/.test(char)) throw new ChatGptExportError('import_invalid_archive', 'trailing data');
        continue;
      }
      if (!started) {
        if (char === '[') started = true;
        else if (!/\s|﻿/.test(char)) throw new ChatGptExportError('import_invalid_archive', 'not a JSON array');
        continue;
      }
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') {
        inString = true;
        if (depth === 0) throw new ChatGptExportError('import_invalid_archive', 'conversation is not an object');
      } else if (char === '{' || char === '[') {
        if (depth === 0) elementStart = index;
        depth += 1;
      } else if (char === '}' || char === ']') {
        if (depth === 0) {
          if (char === ']') { finished = true; continue; }
          throw new ChatGptExportError('import_invalid_archive', 'unbalanced JSON');
        }
        depth -= 1;
        if (depth === 0) {
          pieces.push(textChunk.slice(elementStart, index + 1));
          yield pieces.join('');
          pieces = [];
          pieceBytes = 0;
          elementStart = -1;
        }
      } else if (depth === 0 && char !== ',' && !/\s/.test(char)) {
        throw new ChatGptExportError('import_invalid_archive', 'conversation is not an object');
      }
    }
    if (depth > 0 && elementStart >= 0) {
      const rest = textChunk.slice(elementStart);
      pieceBytes += rest.length;
      if (pieceBytes > maxElementBytes) throw new ChatGptExportError('import_too_large', 'conversation size');
      pieces.push(rest);
    }
  }
  if (!started || !finished || depth !== 0 || inString) throw new ChatGptExportError('import_invalid_archive', 'truncated JSON');
}

function hashConversation(conversation: ChatGptImportedConversation): string {
  const hash = createHash('sha256');
  hash.update(conversation.sourceId);
  for (const message of conversation.messages) hash.update(`\0${message.key}\0${message.role}\0${message.text}`);
  return hash.digest('hex');
}

/** Yields every conversation in a staged export, in file order. */
export async function* readChatGptExport(path: string, options: ReadChatGptExportOptions = {}): AsyncGenerator<ChatGptExportConversation> {
  const maxConversations = options.limits?.maxConversations ?? CHATGPT_EXPORT_LIMITS.maxConversations;
  const maxConversationBytes = options.limits?.maxConversationBytes ?? CHATGPT_EXPORT_LIMITS.maxConversationBytes;
  const archive = await openZipArchive(path, options.limits);
  try {
    const files = archive.entries.filter((entry) => CONVERSATION_FILE.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (files.length === 0) throw new ChatGptExportError('import_invalid_archive', 'no conversations.json');
    let count = 0;
    for (const file of files) {
      const stream = await archive.stream(file);
      try {
        for await (const element of splitJsonArray(stream, maxConversationBytes)) {
          if (options.signal?.aborted) return;
          count += 1;
          if (count > maxConversations) throw new ChatGptExportError('import_too_large', 'conversation count');
          let raw: unknown;
          try {
            raw = JSON.parse(element);
          } catch (error: unknown) {
            throw new ChatGptExportError('import_invalid_archive', error instanceof SyntaxError ? 'conversation JSON' : 'conversation');
          }
          const conversation = mapChatGptConversation(raw);
          yield { ...conversation, sourceHash: hashConversation(conversation) };
        }
      } finally {
        stream.destroy();
      }
    }
  } finally {
    await archive.close();
  }
}
