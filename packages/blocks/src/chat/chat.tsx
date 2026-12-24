/**
 * Chat blocks: chat.message, chat.thread and chat.suggestions. Message text is
 * data from other people and agents, so it is always rendered as text, never
 * as markup. Approvals are not here: only the host draws their buttons.
 */
import { z } from "zod/v4";
import { defineBlock } from "../manifest.js";
import { formatValue, rowKey, rowsOf } from "../format.js";
import { label } from "../styles.js";
import { useBlockTheme } from "../theme.js";

const MAX_TEXT = 20_000;

interface Message {
  role: "user" | "assistant" | "system";
  author: string;
  text: string;
  at: unknown;
}

function toMessage(value: unknown): Message | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const role = record.role === "user" || record.role === "system" ? record.role : "assistant";
  const text = typeof record.text === "string" ? record.text.slice(0, MAX_TEXT) : "";
  return { role, author: typeof record.author === "string" ? record.author.slice(0, 60) : "", text, at: record.at };
}

function Bubble({ message }: { message: Message }) {
  const theme = useBlockTheme();
  const mine = message.role === "user";
  return (
    <article
      style={{
        justifySelf: mine ? "end" : "start",
        maxWidth: "min(100%, 560px)",
        display: "grid",
        gap: 4,
        padding: mine ? "calc(var(--space) * 1.25) calc(var(--space) * 1.75)" : 0,
        borderRadius: "var(--r3)",
        background: mine ? "var(--s3)" : "transparent",
        color: message.role === "system" ? "var(--mu)" : "var(--tx)",
      }}
    >
      {message.author && !mine ? <span style={label}>{message.author}</span> : null}
      <p style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere", lineHeight: 1.55 }}>{message.text}</p>
      {message.at ? <span style={{ ...label, fontSize: 12 }}>{formatValue(message.at, "ago", theme)}</span> : null}
    </article>
  );
}

export const chatMessage = defineBlock({
  manifest: {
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
  },
  Component: ({ data }) => {
    const message = toMessage(data.message);
    return message ? <Bubble message={message} /> : null;
  },
});

export const chatThread = defineBlock({
  manifest: {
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
  },
  Component: ({ props, data }) => {
    const rows = rowsOf(data.messages, props.max);
    return (
      <div role="log" aria-live="polite" aria-label={props.label} style={{ display: "grid", gap: "calc(var(--space) * 2)" }}>
        {rows.map((row, index) => {
          const message = toMessage(row);
          return message ? <Bubble key={rowKey(row, index)} message={message} /> : null;
        })}
      </div>
    );
  },
});

const Suggestion = z.object({ text: z.string().trim().min(1).max(80) });

export const chatSuggestions = defineBlock({
  manifest: {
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
  },
  Component: ({ props, data, emit }) => {
    const bound = rowsOf(data.suggestions, 4).map((row) => Suggestion.safeParse(row)).filter((parsed) => parsed.success).map((parsed) => parsed.data);
    const items = bound.length > 0 ? bound : props.items;
    return (
      <div role="group" aria-label={props.label} style={{ display: "flex", flexWrap: "wrap", gap: "var(--space)" }}>
        {items.map((item) => (
          <button
            key={item.text}
            type="button"
            onClick={() => emit("pick", { text: item.text })}
            style={{ minHeight: 44, padding: "0 calc(var(--space) * 2)", borderRadius: 22, border: "1px solid var(--ln2)", background: "transparent", color: "var(--mu)", font: "inherit", fontSize: 14, cursor: "pointer" }}
          >
            {item.text}
          </button>
        ))}
      </div>
    );
  },
});

