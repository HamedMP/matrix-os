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
  let held = "";
  let payload: string | undefined;
  let discarded = 0;
  let trailerEnded = false;
  let trailerOverflow = false;
  let ordinaryTextAfterTrailer = false;

  function* flushHeld() {
    if (!held) return;
    const event: Delta = { type: "assistant.delta", messageId, delta: held };
    held = "";
    yield event;
  }

  function* acceptTrailer(event: Delta, remaining: string) {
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
    if (!ordinaryTextAfterTrailer && !visible.trim()) {
      discarded = Math.min(maxDiscarded + 1, discarded + visible.length);
      return;
    }
    if (!ordinaryTextAfterTrailer) {
      // If the model resumes its visible reply, preserve signed placeholder
      // offsets after the removed comment with an equally long blank line.
      const padding = discarded <= maxDiscarded ? "\n" + " ".repeat(discarded - 2) + "\n" : "\n";
      for (let offset = 0; offset < padding.length; offset += maxDelta) {
        yield { type: "assistant.delta" as const, messageId, delta: padding.slice(offset, offset + maxDelta) };
      }
    }
    ordinaryTextAfterTrailer = true;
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

    async *filter(events: AsyncIterable<CanonicalProviderRunEvent>): AsyncGenerator<CanonicalProviderRunEvent> {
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
          payload = undefined;
          discarded = 0;
          trailerEnded = trailerOverflow = ordinaryTextAfterTrailer = false;
        }
        if (payload !== undefined) {
          yield* acceptTrailer(event, event.delta);
          continue;
        }

        const combined = held + event.delta;
        const startsItem = !previousText && combined.startsWith(startMarker);
        const markerStart = startsItem ? 0 : combined.indexOf(marker);
        const firstMetadata = markerStart >= 0 && combined[markerStart - 1] === "\n" ? markerStart - 1 : markerStart;
        const retained = markerStart >= 0 ? 0 : trailingMarkerPrefixLength(combined, !previousText);
        const visibleLength = firstMetadata >= 0 ? firstMetadata : combined.length - retained;
        const prefix = held.slice(0, visibleLength);
        const deltaLength = Math.max(0, visibleLength - held.length);
        const delta = event.delta.slice(0, deltaLength);
        held = retained ? combined.slice(-retained) : "";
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
      yield* flushHeld();
    },
  };
}

function trailingMarkerPrefixLength(value: string, mayStartItem: boolean): number {
  for (let length = Math.min(value.length, separatedMarker.length - 1); length > 0; length--) {
    const suffix = value.slice(-length);
    if (separatedMarker.startsWith(suffix) || marker.startsWith(suffix)
      || (mayStartItem && length === value.length && startMarker.startsWith(suffix))) return length;
  }
  return 0;
}
