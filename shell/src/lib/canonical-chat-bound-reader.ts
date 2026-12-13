import type { CanonicalChatNavigationPageQuery } from "@matrix-os/contracts";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { CanonicalShellChatRequestError, createCanonicalShellChatClient } from "./canonical-chat-client";

const canonicalReadPath = /^\/api\/(?:chat-navigation(?:\/page)?|chats\/chat_[A-Za-z0-9_-]+)$/;

/** The Web owner catalog and detail use one pinned, authenticated computer. */
export function createBoundCanonicalShellChatReader(binding: ComputerBinding, lifetime?: AbortSignal) {
  const bindingLifetime = lifetime ? AbortSignal.any([binding.signal, lifetime]) : binding.signal;
  const retired = new AbortController();
  const signal = AbortSignal.any([bindingLifetime, retired.signal]);

  async function read<T>(run: (client: ReturnType<typeof createCanonicalShellChatClient>) => Promise<T>, caller?: AbortSignal) {
    const requestSignal = caller ? AbortSignal.any([signal, caller]) : signal;
    requestSignal.throwIfAborted();
    const verifyTarget = binding.verifyTarget?.bind(binding);
    if (binding.kind !== "hosted" || !verifyTarget) throw new Error("Chat computer unavailable");
    const client = createCanonicalShellChatClient({ gatewayUrl: "", followUpSuggestions: true, fetchFn: async (path, init) => {
      if (typeof path !== "string" || !canonicalReadPath.test(path.split("?", 1)[0]!) || (init?.method && init.method !== "GET")) {
        throw new TypeError("Expected a canonical Chat read");
      }
      const response = await binding.request(path, { expectedTarget: true, canonicalChatRead: true,
        signal: init?.signal ? AbortSignal.any([requestSignal, init.signal]) : requestSignal });
      if (response.status === 409) {
        // The data endpoint has refused this target. Only a fresh reader can use it again.
        retired.abort();
        const probeSignal = caller ? AbortSignal.any([bindingLifetime, caller]) : bindingLifetime;
        if (!probeSignal.aborted) await verifyTarget(probeSignal);
        throw new CanonicalShellChatRequestError(409, "chat_unavailable");
      }
      requestSignal.throwIfAborted();
      return response;
    } });
    const result = await run(client);
    requestSignal.throwIfAborted();
    await verifyTarget(requestSignal);
    requestSignal.throwIfAborted();
    return result;
  }

  return {
    signal,
    target: binding.target,
    navigation: (caller?: AbortSignal) => read(client => client.navigation(), caller),
    navigationPage: (input: CanonicalChatNavigationPageQuery, caller?: AbortSignal) =>
      read(client => client.navigationPage(input), caller),
    detail: (chatId: string, options: { cursor?: string; signal?: AbortSignal } = {}) => read(async client => {
      const result = await client.detail(chatId, options.cursor);
      const chat = result.record.chat;
      if (chat.id !== chatId || chat.ownerScope.type !== "personal" || chat.ownerScope.ownerId !== binding.target.ownerId) {
        throw new Error("Unexpected Chat on this computer");
      }
      return result;
    }, options.signal),
  };
}

export type BoundCanonicalShellChatReader = ReturnType<typeof createBoundCanonicalShellChatReader>;
