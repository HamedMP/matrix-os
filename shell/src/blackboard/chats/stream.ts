/**
 * Chat streams in a view (spec 2797 → `kind: chat` views). A `chats.stream`
 * source answers with a snapshot first (the data route) and then one event
 * per committed message (`source.changed`). The host folds them into the
 * message list the thread's binding reads: a snapshot replaces the list, a
 * message is appended once, and the list keeps the last 200. A stream that
 * drops after it delivered keeps the messages on screen.
 */
import type { BlackboardView } from "@matrix-os/contracts/blackboard";
import type { SourceResults } from "../host/Renderer";

type SourceResult = SourceResults[string];

const STREAM_OPS = new Set(["chats.stream"]);
export const MAX_THREAD_MESSAGES = 200;

/** Names of the view's sources that stream chat messages. */
export function streamSources(view: BlackboardView | null): ReadonlySet<string> {
  const names = new Set<string>();
  for (const [name, source] of Object.entries(view?.sources ?? {})) {
    if ("op" in source && STREAM_OPS.has(source.op)) names.add(name);
  }
  return names;
}

function messageId(value: unknown): string | null {
  const id = (value as { id?: unknown } | null)?.id;
  return typeof id === "string" ? id : null;
}

/** The message list after `next`, given the list so far. */
export function foldStream(previous: SourceResult | undefined, next: SourceResult): SourceResult {
  const prior = previous?.ok && Array.isArray(previous.data) ? previous.data : null;
  if (!next.ok) return prior ? previous! : next;
  if (Array.isArray(next.data)) return { ok: true, data: next.data.slice(-MAX_THREAD_MESSAGES) };
  const event = next.data as { type?: unknown; messages?: unknown; message?: unknown } | null;
  if (event?.type === "snapshot" && Array.isArray(event.messages)) {
    return { ok: true, data: event.messages.slice(-MAX_THREAD_MESSAGES) };
  }
  if (event?.type === "message") {
    const id = messageId(event.message);
    if (!id) return previous ?? { ok: true, data: [] };
    const list = prior ?? [];
    if (list.some((message) => messageId(message) === id)) return previous!;
    return { ok: true, data: [...list, event.message].slice(-MAX_THREAD_MESSAGES) };
  }
  return previous ?? { ok: true, data: [] };
}

/** Folds every stream source of a fetched result set (the snapshot becomes a list). */
export function foldResults(streams: ReadonlySet<string>, results: SourceResults): SourceResults {
  if (streams.size === 0) return results;
  const folded: SourceResults = { ...results };
  for (const name of streams) {
    const result = results[name];
    if (result) folded[name] = foldStream(undefined, result);
  }
  return folded;
}
