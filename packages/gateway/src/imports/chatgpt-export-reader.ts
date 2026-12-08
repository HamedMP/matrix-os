/**
 * Reads a staged ChatGPT export (spec 2793 D2): finds `conversations.json`
 * (or the split `conversations-NNN.json` files) in the archive and yields one
 * mapped conversation at a time. The JSON array is split as it streams, so
 * only one conversation's text is held in memory, and each carries a source
 * hash so a re-import of an unchanged conversation can be skipped.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import {
  CHATGPT_EXPORT_LIMITS, ChatGptExportError, createGeminiDayGrouper, mapChatGptConversation, mapClaudeConversation, type ChatGptImportedConversation,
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

/** Which export a staged file is: picks the mapper (and whether a bare JSON file is accepted). */
export type ChatExportKind = 'chatgpt_export' | 'claude_export' | 'gemini_takeout';

const MAPPERS: Record<'chatgpt_export' | 'claude_export', (raw: unknown) => ChatGptImportedConversation> = {
  chatgpt_export: mapChatGptConversation,
  claude_export: mapClaudeConversation,
};

/** Takeout's Gemini activity in JSON, under a localized folder ("My Activity/Gemini Apps", "Meine Aktivitäten/Gemini-Apps"). */
const GEMINI_ACTIVITY_FILE = /(^|\/)[^/]*gemini[^/]*\/MyActivity\.json$/i;

async function isZip(path: string): Promise<boolean> {
  const handle = await open(path, 'r');
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    return bytesRead === 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05);
  } finally {
    await handle.close();
  }
}

/** Yields every conversation in a staged export, in file order. Claude also accepts a bare conversations.json. */
export async function* readChatExport(path: string, options: ReadChatGptExportOptions & { kind: ChatExportKind }): AsyncGenerator<ChatGptExportConversation> {
  const maxConversations = options.limits?.maxConversations ?? CHATGPT_EXPORT_LIMITS.maxConversations;
  const maxConversationBytes = options.limits?.maxConversationBytes ?? CHATGPT_EXPORT_LIMITS.maxConversationBytes;
  let count = 0;
  const emit = (conversation: ChatGptImportedConversation): ChatGptExportConversation => {
    count += 1;
    if (count > maxConversations) throw new ChatGptExportError('import_too_large', 'conversation count');
    return { ...conversation, sourceHash: hashConversation(conversation) };
  };
  async function* elements(stream: Readable): AsyncGenerator<unknown> {
    try {
      for await (const element of splitJsonArray(stream, maxConversationBytes)) {
        if (options.signal?.aborted) return;
        try {
          yield JSON.parse(element) as unknown;
        } catch (error: unknown) {
          throw new ChatGptExportError('import_invalid_archive', error instanceof SyntaxError ? 'conversation JSON' : 'conversation');
        }
      }
    } finally {
      stream.destroy();
    }
  }
  async function* fromStream(stream: Readable): AsyncGenerator<ChatGptExportConversation> {
    if (options.kind === 'gemini_takeout') {
      // One conversation per UTC day, finished when the day changes (bounded by one day's items).
      const grouper = createGeminiDayGrouper();
      for await (const item of elements(stream)) {
        const day = grouper.push(item);
        if (day) yield emit(day);
      }
      if (options.signal?.aborted) return;
      const last = grouper.flush();
      if (last) yield emit(last);
      return;
    }
    const map = MAPPERS[options.kind];
    for await (const raw of elements(stream)) yield emit(map(raw));
  }

  if (options.kind === 'claude_export' && !await isZip(path)) {
    const { size } = await stat(path);
    if (size > (options.limits?.maxArchiveBytes ?? CHATGPT_EXPORT_LIMITS.maxArchiveBytes)) throw new ChatGptExportError('import_too_large', 'file size');
    yield* fromStream(createReadStream(path));
    return;
  }
  const archive = await openZipArchive(path, options.limits);
  try {
    const pattern = options.kind === 'gemini_takeout' ? GEMINI_ACTIVITY_FILE : CONVERSATION_FILE;
    const files = archive.entries.filter((entry) => pattern.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (files.length === 0) throw new ChatGptExportError('import_invalid_archive', options.kind === 'gemini_takeout' ? 'no Gemini activity JSON' : 'no conversations.json');
    for (const file of files) {
      if (options.signal?.aborted) return;
      yield* fromStream(await archive.stream(file));
    }
  } finally {
    await archive.close();
  }
}

/** Yields every conversation in a staged ChatGPT export (zip only), in file order. */
export function readChatGptExport(path: string, options: ReadChatGptExportOptions = {}): AsyncGenerator<ChatGptExportConversation> {
  return readChatExport(path, { ...options, kind: 'chatgpt_export' });
}
