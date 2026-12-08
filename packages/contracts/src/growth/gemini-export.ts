/**
 * Gemini Takeout import (spec 2793 R-IMP-7; Figma 81.10). Google Takeout's
 * "Gemini Apps" My Activity (JSON format) lists one prompt and answer per
 * item, newest first, with no conversation ids. Items are grouped into one
 * conversation per UTC day, in time order; answer HTML becomes plain text and
 * is never rendered. Items that are not prompts (settings, Gem use) are
 * skipped and counted.
 */
import { CHATGPT_EXPORT_LIMITS, ChatGptExportError, type ChatGptImportedConversation, type ChatGptImportedMessage } from "#growth/chatgpt-export";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? value as Json : {});

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", "#39": "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8}|#39);/gi, (match, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[name.toLowerCase()] ?? match;
  });
}

/** Plain text from Takeout's answer HTML: block ends become line breaks, scripts and styles are dropped, tags removed. */
export function geminiHtmlToText(html: string): string {
  const withoutCode = html.slice(0, 2_000_000)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|div|h[1-6]|tr|pre|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(withoutCode).split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
}

const PROMPT_PREFIX = /^Prompted\s+/;

/** One Takeout item as a prompt/answer pair, or null when it is not a prompt. */
function promptOf(item: Json): { at: string; prompt: string; answer: string; attachments: number } | null {
  if (typeof item.time !== "string" || typeof item.title !== "string") return null;
  const time = Date.parse(item.time);
  if (!Number.isFinite(time)) return null;
  const answerHtml = Array.isArray(item.safeHtmlItem) ? item.safeHtmlItem.map(object).map((entry) => (typeof entry.html === "string" ? entry.html : "")).join("\n") : "";
  // English Takeouts say "Prompted …"; other languages have an answer but a different prefix.
  if (!PROMPT_PREFIX.test(item.title) && !answerHtml) return null;
  const prompt = item.title.replace(PROMPT_PREFIX, "").trim();
  if (!prompt) return null;
  const attachments = Array.isArray(item.attachedFiles) ? item.attachedFiles.length : 0;
  return { at: new Date(time).toISOString(), prompt, answer: geminiHtmlToText(answerHtml), attachments: Math.min(attachments, 1_000) };
}

/**
 * Groups Takeout items into per-day conversations while streaming: `push`
 * returns a finished day when the day changes, `flush` the last one. Memory is
 * bounded by one day's items.
 */
export function createGeminiDayGrouper() {
  let day: string | null = null;
  let pairs: Array<NonNullable<ReturnType<typeof promptOf>>> = [];
  let skipped = 0;

  function finish(): ChatGptImportedConversation | null {
    if (!day || pairs.length === 0) {
      day = null; pairs = []; skipped = 0;
      return null;
    }
    const ordered = [...pairs].sort((a, b) => a.at.localeCompare(b.at));
    const messages: ChatGptImportedMessage[] = [];
    for (const pair of ordered) {
      const stamp = `t${Date.parse(pair.at)}`;
      messages.push({ key: `${stamp}u`, role: "user", text: pair.prompt, attachments: pair.attachments, createdAt: pair.at });
      if (pair.answer) messages.push({ key: `${stamp}a`, role: "assistant", text: pair.answer, attachments: 0, createdAt: pair.at });
    }
    const conversation: ChatGptImportedConversation = {
      sourceId: `gemini-${day}`, title: `Gemini · ${day}`, messages, skipped,
      createdAt: ordered[0]!.at, updatedAt: ordered[ordered.length - 1]!.at,
    };
    day = null; pairs = []; skipped = 0;
    return conversation;
  }

  return {
    push(raw: unknown): ChatGptImportedConversation | null {
      const item = object(raw);
      const pair = promptOf(item);
      const itemDay = typeof item.time === "string" && Number.isFinite(Date.parse(item.time)) ? new Date(Date.parse(item.time)).toISOString().slice(0, 10) : null;
      let done: ChatGptImportedConversation | null = null;
      if (itemDay && day && itemDay !== day) done = finish();
      if (itemDay && !day) day = itemDay;
      if (!pair) {
        skipped += 1;
        return done;
      }
      if (pairs.length * 2 >= CHATGPT_EXPORT_LIMITS.maxMessages) throw new ChatGptExportError("import_too_large", "messages in one day");
      pairs.push(pair);
      return done;
    },
    flush: finish,
  };
}

/** Whole-array form of the grouper (tests and small archives). */
export function groupGeminiActivity(items: readonly unknown[]): ChatGptImportedConversation[] {
  const grouper = createGeminiDayGrouper();
  const out: ChatGptImportedConversation[] = [];
  for (const item of items) {
    const done = grouper.push(item);
    if (done) out.push(done);
  }
  const last = grouper.flush();
  if (last) out.push(last);
  return out;
}
