/** Chat blocks: manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";

export const Suggestion = z.object({ text: z.string().trim().min(1).max(80) });

export const chatMessageManifest = blockManifest({
    type: "chat.message",
    version: 1,
    category: "chat",
    summary: "One chat message: the owner's on the right, an agent's on the left.",
    props: z.object({}),
    binds: { message: { kind: "any" } },
    events: {},
    size: { minSpan: 3, idealSpan: 8, minHeight: 1 },
    use: ["a single message, such as the last reply of a chat"],
    avoid: ["a whole conversation: use chat.thread"],
    examples: [{ prompt: "Show the last reply", node: { id: "n_last", type: "chat.message", bind: { message: "messages | last" } } }],
    empty: "No message yet",
    a11y: { role: "article", label: "Message" },
  });

export const chatThreadManifest = blockManifest({
    type: "chat.thread",
    version: 1,
    category: "chat",
    summary: "A conversation, oldest message first, that grows as new messages arrive.",
    props: z.object({ max: z.int().min(1).max(500).default(200), label: z.string().max(60).default("Conversation") }),
    binds: { messages: { kind: "any" } },
    events: {},
    size: { minSpan: 4, idealSpan: 8, minHeight: 6 },
    use: ["the body of a chat or a bot's conversation"],
    avoid: ["a list of chats: use chat.list"],
    examples: [{ prompt: "Show this chat", node: { id: "n_thread", type: "chat.thread", bind: { messages: "messages" } } }],
    empty: "No messages yet",
    a11y: { role: "log", label: "Conversation" },
    copy: ["label"],
  });

export const chatSuggestionsManifest = blockManifest({
    type: "chat.suggestions",
    version: 1,
    category: "chat",
    summary: "Up to four quiet suggestions the owner can pick instead of typing.",
    props: z.object({ items: z.array(Suggestion).max(4).default([]), label: z.string().max(60).default("Suggestions") }),
    binds: { suggestions: { kind: "rows", of: { kind: "record", fields: { text: { kind: "string" } } } } },
    events: { pick: Suggestion },
    size: { minSpan: 3, idealSpan: 8, minHeight: 1 },
    use: ["next steps after a reply", "ideas on an empty board"],
    avoid: ["more than four choices: use list"],
    examples: [{ prompt: "Suggest what to build first", node: { id: "n_ideas", type: "chat.suggestions", props: { items: [{ text: "Track my spending" }, { text: "Plan my week" }] } } }],
    empty: "No suggestions",
    a11y: { role: "group", label: "Suggestions" },
    copy: ["label"],
  });
