/**
 * The Chats view's blocks (stack F5): chat.header, chat.tool, chat.thinking,
 * chat.approval, chat.ask, chat.artifact, chat.list and nav.rail. Manifests
 * only; server-safe (no React), loaded by the gateway and the kernel.
 *
 * `chat.approval` is a trust prompt (spec → Protected core): it only shows that
 * an approval is pending and routes the press to the host prompt through
 * `review`. It has no approve or deny event, so no view can answer one.
 */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { ROWS } from "#blocks/manifests/data";

const Id = z.object({ id: z.string().max(80) });
const Artifact = z.object({ id: z.string().max(80), slug: z.string().max(80) });

export const chatHeaderManifest = blockManifest({
  type: "chat.header",
  version: 1,
  category: "chat",
  summary: "The open chat's title with its agent, branch and project, and optional link and more buttons.",
  props: z.object({}),
  binds: { chat: { kind: "any" } },
  events: { link: z.object({}), more: z.object({}) },
  size: { minSpan: 4, idealSpan: 8, minHeight: 1 },
  use: ["the top of a chat"],
  avoid: ["a list of chats: use chat.list"],
  examples: [{ prompt: "The open chat's title", node: { id: "n_head", type: "chat.header", bind: { chat: "chat" } } }],
  empty: "No chat open",
  a11y: { role: "heading", label: "Chat" },
});

export const chatToolManifest = blockManifest({
  type: "chat.tool",
  version: 1,
  category: "chat",
  summary: "What an agent did in one turn, one row per step, with output the owner can open.",
  props: z.object({ max: z.int().min(1).max(50).default(20) }),
  binds: { steps: ROWS },
  events: { stepSelect: Id },
  size: { minSpan: 4, idealSpan: 8, minHeight: 2 },
  use: ["files edited, tests run and commands an agent ran"],
  avoid: ["the agent's reply: use chat.message"],
  examples: [{ prompt: "What the builder did", node: { id: "n_steps", type: "chat.tool", bind: { steps: "turn.steps" } } }],
  empty: "No steps yet",
  a11y: { role: "list", label: "Steps" },
});

export const chatThinkingManifest = blockManifest({
  type: "chat.thinking",
  version: 1,
  category: "chat",
  summary: "One quiet line saying what an agent is working on right now.",
  props: z.object({}),
  binds: { text: { kind: "string" } },
  events: {},
  size: { minSpan: 3, idealSpan: 8, minHeight: 1 },
  use: ["the end of a thread while an agent works"],
  avoid: ["a finished step: use chat.tool"],
  examples: [{ prompt: "Show what the agent is doing", node: { id: "n_think", type: "chat.thinking", bind: { text: "turn.activity" } } }],
  empty: "Not working on anything",
  a11y: { role: "status", label: "Working on" },
});

export const chatApprovalManifest = blockManifest({
  type: "chat.approval",
  version: 1,
  category: "chat",
  summary: "Shows that an agent is waiting for the owner's approval; the host draws the answer.",
  props: z.object({}),
  binds: { approval: { kind: "any" } },
  events: { review: Id },
  size: { minSpan: 4, idealSpan: 8, minHeight: 2 },
  use: ["a pending merge, push or other approval inside a chat"],
  avoid: ["answering the approval: only the host prompt can", "a command an agent wants to run: use chat.command"],
  examples: [{ prompt: "The approval this chat is waiting on", node: { id: "n_apr", type: "chat.approval", bind: { approval: "approvals | first" }, actions: { review: { op: "view.open", input: { approval: "{{ id }}" } } } } }],
  empty: "Nothing waiting",
  a11y: { role: "article", label: "Approval" },
});

export const chatAskManifest = blockManifest({
  type: "chat.ask",
  version: 1,
  category: "chat",
  summary: "An agent's question with a few choices; the recommended one is marked.",
  props: z.object({}),
  binds: { ask: { kind: "any" } },
  events: { answer: z.object({ id: z.string().max(80), option: z.string().max(80) }) },
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["a question an agent asks mid-chat"],
  avoid: ["a setting the owner changes later: use radio"],
  examples: [{ prompt: "The builder's question", node: { id: "n_ask", type: "chat.ask", bind: { ask: "questions | first" }, actions: { answer: { op: "chats.send", input: { question: "{{ id }}", option: "{{ option }}" } } } } }],
  empty: "No question",
  a11y: { role: "radiogroup", label: "Question" },
});

export const chatArtifactManifest = blockManifest({
  type: "chat.artifact",
  version: 1,
  category: "chat",
  summary: "Something a chat made, such as an app or a view, with open, put on home and undo.",
  props: z.object({}),
  binds: { artifact: { kind: "any" } },
  events: { open: Artifact, pin: Artifact, undo: Artifact },
  size: { minSpan: 4, idealSpan: 6, minHeight: 2 },
  use: ["the app or view a chat just built"],
  avoid: ["an app that is already installed: use app.tile"],
  examples: [{ prompt: "What this chat made", node: { id: "n_made", type: "chat.artifact", bind: { artifact: "turn.artifact" }, actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } } } } }],
  empty: "Nothing made yet",
  a11y: { role: "article", label: "Made in this chat" },
});

export const chatListManifest = blockManifest({
  type: "chat.list",
  version: 1,
  category: "chat",
  summary: "Chats with their last line and time, pinned and unread marked, the open one highlighted.",
  props: z.object({ max: z.int().min(1).max(200).default(50), label: z.string().max(60).default("Chats") }),
  binds: { chats: ROWS, current: { kind: "string" } },
  events: { chatSelect: Id },
  size: { minSpan: 3, idealSpan: 4, minHeight: 4 },
  use: ["the owner's chats beside the open one"],
  avoid: ["a conversation: use chat.thread"],
  examples: [{ prompt: "My chats", node: { id: "n_chats", type: "chat.list", bind: { chats: "chats", current: "state.chat" }, actions: { chatSelect: { op: "state.set", input: { chat: "{{ id }}" } } } } }],
  empty: "No chats yet",
  a11y: { role: "list", label: "Chats" },
  copy: ["label"],
  isEmpty: (data) => !Array.isArray(data.chats) || data.chats.length === 0,
});

export const navRailManifest = blockManifest({
  type: "nav.rail",
  version: 1,
  category: "nav",
  summary: "A sidebar of titled sections, such as agents, worktrees and pinned chats, with statuses.",
  props: z.object({ label: z.string().max(60).default("Navigation") }),
  binds: { sections: ROWS, current: { kind: "string" } },
  events: { select: z.object({ section: z.string().max(80), id: z.string().max(80) }) },
  size: { minSpan: 2, idealSpan: 3, minHeight: 6 },
  use: ["the side of the Chats view", "sections of a settings page"],
  avoid: ["one flat list: use list", "switching views of one app: use nav.tabs"],
  examples: [{ prompt: "Agents, worktrees and pinned chats down the side", node: { id: "n_side", type: "nav.rail", bind: { sections: "sidebar", current: "state.selected" }, actions: { select: { op: "state.set", input: { selected: "{{ id }}" } } } } }],
  empty: "Nothing to show",
  a11y: { role: "navigation", label: "Navigation" },
  copy: ["label"],
  isEmpty: (data) => !Array.isArray(data.sections) || data.sections.length === 0,
});
