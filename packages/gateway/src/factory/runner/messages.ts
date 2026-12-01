/**
 * Typing thread messages into a running stage (spec 2730 "Talking to
 * employees" 3, "Failure modes"). Messages are kept in arrival order, batched
 * into as few sends as fit, and each message id is typed at most once. A send
 * that definitely did not arrive (the agent refused input) is retried once
 * after 2 minutes; after that the message waits for the agent's next idle
 * moment and the thread is told it is queued. A send whose outcome is unknown
 * is never repeated.
 */
import type { TerminalRef } from "@matrix-os/contracts";
import type { RelayThreadMessage } from "@matrix-os/contracts/factory";
import { TERMINAL_SEND_TEXT_MAX_CHARS, TerminalAgentVerbError } from "../../terminal-agent/verbs.js";
import { messageDeliveries } from "./stage-inputs.js";
import type { FactoryTerminalPort } from "./terminal-port.js";

export const MESSAGE_RETRY_MS = 2 * 60_000;
const MAX_SEEN = 1_024;
const MAX_PENDING = 100;

export interface StageMessageQueue {
  /** Queue messages in order, all or none; ids already seen are skipped. Returns how many were new, or why none were taken. */
  enqueue(messages: readonly RelayThreadMessage[]): number | "full" | "closed";
  /** The ids `enqueue` would take now: not typed or queued before. */
  fresh(messages: readonly RelayThreadMessage[]): string[];
  /** Type what is pending now (called on arrival and whenever the agent goes idle). */
  drain(): Promise<void>;
  pending(): number;
  /** Stop typing; returns the ids still queued that no part of was typed (a batch being typed is never reported). */
  close(): string[];
}

export function createStageMessageQueue(options: {
  terminal: Pick<FactoryTerminalPort, "send">;
  ref: TerminalRef;
  /** Told once per batch that could not be typed after its retry. */
  onQueued?: (count: number) => void;
  /** Awaited before a batch's first part is typed (the crash ledger forgets it); a failure retries the batch later. */
  onTyping?: (messages: readonly RelayThreadMessage[]) => Promise<void>;
  /** Told once per batch that was typed (the agent's interventions count). */
  onTyped?: (messages: readonly RelayThreadMessage[]) => void;
  setTimer?: (callback: () => void, ms: number) => { cancel(): void };
  maxChars?: number;
  log?: (message: string) => void;
}): StageMessageQueue {
  const log = options.log ?? ((message: string) => console.warn(`[factory-runner] ${message}`));
  const maxChars = options.maxChars ?? TERMINAL_SEND_TEXT_MAX_CHARS - 64;
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => {
    const handle = setTimeout(callback, ms);
    handle.unref?.();
    return { cancel: () => clearTimeout(handle) };
  });
  const seen = new Set<string>();
  const queue: RelayThreadMessage[] = [];
  let draining: Promise<void> | null = null;
  let retry: { cancel(): void } | null = null, failedOnce = false;
  let typedParts = 0, held = 0; // held: leading messages being (or partly) typed, which close() never reports
  let queuedNotice = false;
  let closed = false;

  function remember(id: string): void {
    seen.add(id);
    while (seen.size > MAX_SEEN) seen.delete(seen.values().next().value!);
  }

  async function drainOnce(): Promise<void> {
    while (queue.length > 0 && !closed) {
      // One delivery's worth of messages in order, or every part of one long message.
      let count = 0;
      for (let length = 1; length <= queue.length; length += 1) {
        if (messageDeliveries(queue.slice(0, length), maxChars).length > 1) break;
        count = length;
      }
      count = Math.max(count, 1);
      const batch = queue.slice(0, count); held = count;
      const parts = messageDeliveries(batch, maxChars);
      // A refused part is retried from that part, so earlier parts are never typed twice. A part whose outcome is
      // unknown may have arrived: it is never repeated, but the parts after it were never tried, so they are still typed.
      let refused = false;
      if (typedParts === 0 && options.onTyping) {
        try {
          await options.onTyping(batch);
        } catch (error: unknown) {
          log(`message ledger update failed: ${error instanceof Error ? error.name : "unknown"}`);
          refused = true;
        }
      }
      for (; !refused && typedParts < parts.length; typedParts += 1) {
        try {
          await options.terminal.send(options.ref, parts[typedParts]!);
        } catch (error: unknown) {
          if ((refused = error instanceof TerminalAgentVerbError && ["blocked", "cancelled", "not_found", "invalid_request"].includes(error.code))) break;
          log(`message send outcome unknown: ${error instanceof Error ? error.name : "unknown"}`);
        }
      }
      if (refused) {
        // Definitely not typed: retry once after 2 minutes, then wait for the next idle moment.
        if (!failedOnce) {
          failedOnce = true;
          retry ??= setTimer(() => { retry = null; void drain(); }, MESSAGE_RETRY_MS);
        } else if (!queuedNotice) {
          queuedNotice = true;
          options.onQueued?.(queue.length);
        }
        held = typedParts > 0 ? count : 0; return;
      }
      queue.splice(0, count); typedParts = 0; held = 0;
      failedOnce = false; queuedNotice = false;
      options.onTyped?.(batch);
    }
  }

  function drain(): Promise<void> {
    if (draining) return draining;
    draining = drainOnce().finally(() => { draining = null; });
    return draining;
  }

  const unseen = (messages: readonly RelayThreadMessage[]) => messages.filter((message, index) => !seen.has(message.messageId) && messages.findIndex((other) => other.messageId === message.messageId) === index);
  return {
    enqueue(messages) {
      if (closed) return "closed";
      const fresh = unseen(messages);
      // A full queue refuses the whole delivery (the sender keeps it pending and retries) instead of dropping an accepted message.
      if (queue.length + fresh.length > MAX_PENDING) return "full";
      for (const message of fresh) { remember(message.messageId); queue.push(message); }
      return fresh.length;
    },
    fresh: (messages) => unseen(messages).map((message) => message.messageId),
    drain,
    pending: () => queue.length,
    close() {
      closed = true;
      retry?.cancel(); retry = null;
      return queue.slice(held).map((message) => message.messageId);
    },
  };
}
