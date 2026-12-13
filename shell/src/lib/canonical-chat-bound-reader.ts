import type { CanonicalChatNavigationPageQuery } from "@matrix-os/contracts";
import type { ComputerBinding } from "@matrix-os/ui/computers";
import { CanonicalShellChatRequestError, createCanonicalShellChatClient } from "./canonical-chat-client";

const canonicalReadPath = /^\/api\/(?:chat-navigation(?:\/page)?|chats\/chat_[A-Za-z0-9_-]+)$/;

/** The Web owner catalog and detail use one pinned, authenticated computer. */
export function createBoundCanonicalShellChatReader(binding: ComputerBinding, lifetime?: AbortSignal) {
  const signal = lifetime ? AbortSignal.any([binding.signal, lifetime]) : binding.signal;

  async function read<T>(run: (client: ReturnType<typeof createCanonicalShellChatClient>) => Promise<T>, caller?: AbortSignal) {
    const requestSignal = caller ? AbortSignal.any([signal, caller]) : signal;
    requestSignal.throwIfAborted();
    if (binding.kind !== "hosted" || !binding.verifyTarget) throw new Error("Chat computer unavailable");
    const client = createCanonicalShellChatClient({ gatewayUrl: "", followUpSuggestions: true, fetchFn: async (path, init) => {
      if (typeof path !== "string" || !canonicalReadPath.test(path.split("?", 1)[0]!) || (init?.method && init.method !== "GET")) {
        throw new TypeError("Expected a canonical Chat read");
      }
      return binding.request(path, { expectedTarget: true, canonicalChatRead: true,
        signal: init?.signal ? AbortSignal.any([requestSignal, init.signal]) : requestSignal });
    } });
    const result = await run(client).catch(async (error: unknown) => {
      if (error instanceof CanonicalShellChatRequestError && error.status === 409) {
        // The Gateway can see a replacement between the host probe and dispatch.
        await binding.verifyTarget?.(requestSignal);
      }
      throw error;
    });
    await binding.verifyTarget(requestSignal);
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
