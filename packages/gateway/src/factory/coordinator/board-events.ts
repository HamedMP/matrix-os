/**
 * Board change signals for the coordinator's "always listening" loop. The
 * integrator feeds it from two places: the board's task event publisher
 * (`emit` from a tee around the 2699 `publish` option) and the chat outbox
 * (`fromChatOutbox`, since every task is a chat). Listeners are capped and
 * isolated; a signal only schedules a reconcile, it never carries data.
 */
import type { FactoryBoardEvents, FactoryBoardSignal } from "./types.js";

const MAX_LISTENERS = 16;

export interface FactoryBoardEventSource {
  events: FactoryBoardEvents;
  emit(signal: FactoryBoardSignal): void;
  /**
   * Observe committed chat events (pass `chatRepository.addOutboxObserver`);
   * returns the observer's disposer.
   */
  fromChatOutbox(addObserver: (observer: (input: { event: { chatId: string; eventType: string } }) => void) => { dispose(): void }): { dispose(): void };
}

export function createFactoryBoardEventSource(log: (message: string) => void = (message) => console.warn(`[factory-board] ${message}`)): FactoryBoardEventSource {
  const listeners = new Set<(signal: FactoryBoardSignal) => void>();
  const emit = (signal: FactoryBoardSignal) => {
    for (const listener of listeners) {
      try {
        listener(signal);
      } catch (error) {
        log(`board signal listener failed: ${error instanceof Error ? error.name : typeof error}`);
      }
    }
  };
  return {
    events: {
      subscribe(listener) {
        if (listeners.size >= MAX_LISTENERS) throw new Error("Too many factory board listeners");
        listeners.add(listener);
        return { dispose: () => { listeners.delete(listener); } };
      },
    },
    emit,
    fromChatOutbox(addObserver) {
      return addObserver(({ event }) => {
        if (event.eventType === "chat.updated" || event.eventType === "chat.deleted" || event.eventType === "turn.accepted") {
          emit({ type: `chat:${event.eventType}` });
        }
      });
    },
  };
}
