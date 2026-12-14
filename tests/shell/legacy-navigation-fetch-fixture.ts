import { vi } from "vitest";
/** Existing transcript tests exercise an explicitly unsupported navigation API. */
export function stubLegacyChatFetch(fetchFn: unknown): void {
  const transport = fetchFn as typeof fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes("/api/chat-navigation?")) {
      return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
    }
    if (/\/api\/chat-agents(?:\?|$)/.test(path)) {
      return Promise.resolve(Response.json({ enabled: true, agents: [] }));
    }
    if (/\/api\/chats\/[^/?]+\/bot(?:\?|$)/.test(path)) {
      return Promise.resolve(Response.json({ agentId: null }));
    }
    if (typeof input === "string") {
      const queryStart = input.indexOf("?");
      const route = input.slice(0, queryStart);
      if (queryStart !== -1 && /\/api\/chats\/[^/]+(?:\/turns)?$/.test(route)) {
        const query = input.slice(queryStart + 1);
        const fields = query.split("&");
        const index = fields.indexOf("followUpSuggestions=1");
        // These fixtures route legacy responses. Recognize only the supported
        // capability and preserve the other query fields verbatim.
        if (index !== -1 && new URLSearchParams(query).getAll("followUpSuggestions").length === 1) {
          fields.splice(index, 1);
          return transport(fields.length ? `${route}?${fields.join("&")}` : route, init);
        }
      }
    }
    return transport(input, init);
  });
}
