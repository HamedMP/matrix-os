import { CHAT_FOLLOW_UP_MAX_LENGTH, CHAT_FOLLOW_UP_TRAILER_PREFIX as marker, decodeChatFollowUpTrailer, type CanonicalChatMessagePart } from "@matrix-os/contracts";
import { renderGroundedChatFollowUp } from "./chat-follow-up-prompt.js";
import { CanonicalProviderRunEventSchema, type CanonicalProviderRunEvent } from "./provider-adapter.js";

type Delta = Extract<CanonicalProviderRunEvent, { type: "assistant.delta" }>;
const separatedMarker = "\n" + marker;
const startMarker = marker.slice(1);
const maxPayload = CHAT_FOLLOW_UP_MAX_LENGTH * 6 + 8;
const maxDelta = 4_000;
const maxDiscarded = maxPayload + separatedMarker.length + maxDelta;

/** Hold only a potential marker prefix during ordinary streaming. After a
 * marker arrives, its single line is internal metadata even if malformed. */
export function createChatFollowUpEventFilter(userParts: CanonicalChatMessagePart[]) {
  let messageId: string | undefined;
  let previousText = false;
  let atMessageStart = true;
  let held = "";
  let payload: string | undefined;
  let discarded = 0;
  let trailerEnded = false;
  let trailerOverflow = false;
  let whitespaceAfterTrailer = "";
  let ordinaryTextAfterTrailer = false;

  function* flushHeld() {
    if (!held) return;
    const event: Delta = { type: "assistant.delta", messageId, delta: held };
    held = "";
    yield event;
  }

  function* acceptTrailer(event: Delta, remaining: string): Generator<Delta> {
    let visible = remaining;
    if (!trailerEnded) {
      const lineEnd = remaining.indexOf("\n");
      const line = lineEnd === -1 ? remaining : remaining.slice(0, lineEnd);
      if ((payload?.length ?? 0) + line.length > maxPayload) trailerOverflow = true;
      else if (!trailerOverflow) payload += line;
      discarded = Math.min(maxDiscarded + 1, discarded + line.length + Number(lineEnd >= 0));
      if (lineEnd === -1) return;
      trailerEnded = true;
      visible = remaining.slice(lineEnd + 1);
    }
    if (!ordinaryTextAfterTrailer) {
      // Hold trailing whitespace until the next visible content. The same bytes
      // must survive recovery regardless of how the provider chunked them.
      const contentStart = visible.search(/\S/u);
      const whitespaceEnd = contentStart === -1 ? visible.length : contentStart;
      const room = Math.max(0, maxDiscarded + 1 - discarded - whitespaceAfterTrailer.length);
      whitespaceAfterTrailer += visible.slice(0, Math.min(whitespaceEnd, room));
      if (contentStart === -1) return;

      // Stable-length padding preserves the signed placeholder offsets.
      if (discarded + whitespaceAfterTrailer.length > maxDiscarded) discarded = maxDiscarded + 1;
      const padding = discarded <= maxDiscarded
        ? "\n" + " ".repeat(discarded - 2) + "\n" + whitespaceAfterTrailer : "\n";
      whitespaceAfterTrailer = "";
      for (let offset = 0; offset < padding.length; offset += maxDelta) {
        yield { type: "assistant.delta", messageId, delta: padding.slice(offset, offset + maxDelta) };
      }
      visible = visible.slice(contentStart);
      ordinaryTextAfterTrailer = true;
    }
    const start = event.delta.length - visible.length;
    const credentials = discarded <= maxDiscarded ? event.credentials?.filter(item => item.offset >= start)
      .map(item => ({ ...item, offset: item.offset - start })) : undefined;
    yield { ...event, delta: visible, credentials };
  }

  return {
    suggestion(): { messageId?: string; text: string } | undefined {
      if (!previousText || payload === undefined || trailerOverflow || ordinaryTextAfterTrailer) return undefined;
      const text = renderGroundedChatFollowUp(decodeChatFollowUpTrailer(payload), userParts);
      return text ? { messageId, text } : undefined;
    },

    async *filter(events: AsyncIterable<CanonicalProviderRunEvent>, flushTail = true): AsyncGenerator<CanonicalProviderRunEvent> {
      for await (const raw of events) {
        const event = CanonicalProviderRunEventSchema.parse(raw);
        if (event.type !== "assistant.delta") {
          if (event.type === "run.completed") yield* flushHeld();
          yield event;
          continue;
        }
        if (event.messageId !== messageId) {
          yield* flushHeld();
          messageId = event.messageId;
          previousText = false;
          atMessageStart = true;
          payload = undefined;
          whitespaceAfterTrailer = "";
          discarded = 0;
          trailerEnded = trailerOverflow = ordinaryTextAfterTrailer = false;
        }
        if (payload !== undefined) {
          yield* acceptTrailer(event, event.delta);
          continue;
        }

        const combined = held + event.delta;
        const startsItem = atMessageStart && combined.startsWith(startMarker);
        const markerStart = startsItem ? 0 : combined.indexOf(marker);
        const firstMetadata = markerStart >= 0 && combined[markerStart - 1] === "\n" ? markerStart - 1 : markerStart;
        const retained = markerStart >= 0 ? 0 : trailingMarkerPrefixLength(combined, atMessageStart);
        const visibleLength = firstMetadata >= 0 ? firstMetadata : combined.length - retained;
        const prefix = held.slice(0, visibleLength);
        const deltaLength = Math.max(0, visibleLength - held.length);
        const delta = event.delta.slice(0, deltaLength);
        held = retained ? combined.slice(-retained) : "";
        if (visibleLength > 0) atMessageStart = false;
        if ((prefix + delta).trim()) previousText = true;
        // A held prefix has no credentials, but prepending it shifts the
        // provider's chunk-relative protected placeholder offsets.
        const prepend = prefix.length + delta.length <= maxDelta ? prefix : "";
        if (prefix && !prepend) yield { type: "assistant.delta", messageId, delta: prefix };
        if (prepend || delta) {
          const credentials = event.credentials?.filter(item => item.offset + item.length <= deltaLength)
            .map(item => ({ ...item, offset: item.offset + prepend.length }));
          yield { ...event, delta: prepend + delta, credentials };
        }
        if (markerStart >= 0) {
          payload = "";
          const afterMarker = markerStart + (startsItem ? startMarker.length : marker.length);
          discarded = afterMarker - firstMetadata;
          yield* acceptTrailer(event, combined.slice(afterMarker));
        }
      }
      if (flushTail) yield* flushHeld();
    },
  };
}

/** Recovery has the raw message, not the original provider chunk boundaries. */
export async function projectRecoveredChatFollowUpText(text: string, pending: boolean): Promise<string> {
  const filter = createChatFollowUpEventFilter([]);
  const events = (async function* () {
    for (let offset = 0; offset < text.length; offset += maxDelta) {
      yield { type: "assistant.delta" as const, delta: text.slice(offset, offset + maxDelta) };
    }
  })();
  let visible = "";
  for await (const event of filter.filter(events, !pending)) {
    if (event.type === "assistant.delta") visible += event.delta;
  }
  return visible;
}

function trailingMarkerPrefixLength(value: string, mayStartItem: boolean): number {
  for (let length = Math.min(value.length, separatedMarker.length - 1); length > 0; length--) {
    const suffix = value.slice(-length);
    if (separatedMarker.startsWith(suffix) || marker.startsWith(suffix)
      || (mayStartItem && length === value.length && startMarker.startsWith(suffix))) return length;
  }
  return 0;
}
