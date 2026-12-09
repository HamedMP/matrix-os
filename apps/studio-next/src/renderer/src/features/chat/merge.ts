import type { CanonicalChatContent, CanonicalChatDetailResponse } from "@matrix-os/contracts";

type Detail = CanonicalChatDetailResponse;

function upsert<T extends { id: string }>(current: readonly T[], incoming: readonly T[] | undefined, cap: number): T[] {
  if (!incoming || incoming.length === 0) return current as T[];
  const next = [...current];
  for (const item of incoming) {
    const at = next.findIndex((candidate) => candidate.id === item.id);
    if (at === -1) next.push(item);
    else next[at] = item;
  }
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/**
 * Applies one `chat.content` frame (event protocol 2) to a loaded chat. A message delta
 * carries only the appended text at `offset`, so a repeated frame rewrites the same span.
 * Frames older than what is loaded are ignored. Never mutates its input.
 */
export function applyContent(detail: Detail, content: CanonicalChatContent): Detail {
  if (content.record.chat.revision < detail.record.chat.revision) return detail;
  let messages = upsert(detail.messages, content.messages, 200);
  const delta = content.messageDelta;
  if (delta) {
    const at = messages.findIndex((message) => message.id === delta.message.id);
    const text = delta.message.parts[0]!.text;
    if (at === -1) {
      messages = [...messages, delta.offset === 0 ? delta.message : { ...delta.message, parts: [{ type: "text", text }] }];
    } else {
      const message = messages[at]!;
      if (message.state === "pending") {
        const parts = [...message.parts];
        const existing = parts[delta.partIndex];
        const before = existing?.type === "text" ? existing.text : "";
        parts[delta.partIndex] = { type: "text", text: before.slice(0, delta.offset) + text };
        messages = messages.map((candidate, index) => (index === at ? { ...message, parts } : candidate));
      }
    }
  }
  const removed = new Set(content.removedActivityIds ?? []);
  const activities = upsert(detail.activities, content.activities, 500).filter((activity) => !removed.has(activity.id));
  return {
    ...detail,
    record: content.record,
    messages,
    turns: upsert(detail.turns, content.turns, 100),
    runs: upsert(detail.runs, content.runs, 100),
    activities,
    ...(content.queuedTurns ? { queuedTurns: content.queuedTurns } : {}),
    ...(content.terminalSessionIds ? { terminalSessionIds: content.terminalSessionIds } : {}),
  };
}

/** Admission responses carry the record, the user message, the turn and the run. */
export function applyAdmission(detail: Detail, admission: Pick<Detail, "record"> & { message?: Detail["messages"][number]; turn: Detail["turns"][number]; run: Detail["runs"][number] }): Detail {
  return {
    ...detail,
    record: admission.record.chat.revision >= detail.record.chat.revision ? admission.record : detail.record,
    messages: admission.message ? upsert(detail.messages, [admission.message], 200) : detail.messages,
    turns: upsert(detail.turns, [admission.turn], 100),
    runs: upsert(detail.runs, [admission.run], 100),
  };
}

const MAX_FRAME_CHARS = 512 * 1024;

/**
 * Incremental Server-Sent Events parser: feed decoded text, get one parsed JSON value per
 * `data:` event. Comments and malformed or oversized events are dropped.
 */
export function createSseParser(onFrame: (frame: unknown) => void, maxChars = MAX_FRAME_CHARS): (chunk: string) => void {
  let buffer = "";
  return (chunk) => {
    buffer += chunk.replace(/\r\n/g, "\n");
    let end = buffer.indexOf("\n\n");
    while (end !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
      if (data && data.length <= maxChars) {
        try {
          onFrame(JSON.parse(data));
        } catch (error: unknown) {
          console.warn("[chat] dropped a malformed stream frame", error instanceof Error ? error.name : "UnknownError");
        }
      }
      end = buffer.indexOf("\n\n");
    }
    if (buffer.length > maxChars * 2) buffer = "";
  };
}
