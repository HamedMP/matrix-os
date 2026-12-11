import { createStore, useStore } from "zustand";
import type { ApiClient } from "../../lib/api";
import type { CanonicalChatEventSource } from "../../lib/canonical-chat-client";

type NativeChatEvents = {
  api: ApiClient;
  authGeneration: number;
  runtimeSlot: string | null;
  source: CanonicalChatEventSource;
};

// The native badge owns one source for the currently authenticated connection.
const events = createStore<NativeChatEvents | null>(() => null);

export function attachNativeChatEvents(binding: NativeChatEvents): () => void {
  events.setState(binding, true);
  return () => {
    if (events.getState() === binding) events.setState(null, true);
  };
}

export function useNativeChatEvents(api: ApiClient | null, authGeneration: number, runtimeSlot: string | null) {
  return useStore(events, binding => binding?.api === api && binding.authGeneration === authGeneration
    && binding.runtimeSlot === runtimeSlot ? binding.source : undefined);
}
