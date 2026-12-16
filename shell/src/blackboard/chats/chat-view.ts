/**
 * The open Chat in a `kind: chat` view (spec 2797 → Today's Matrix, rebuilt
 * with views). The view names it in `state.chat`; until it does, the most
 * recent Chat in the view's `chat.list` is open, and the host saves that
 * choice into the view so its stream follows it. The thread's input is the
 * node whose `send` action is `chats.send`: the composer sends through it.
 */
import { evaluateExpression, type BlackboardView, type JsonPatchOp, type ViewNode } from "@matrix-os/contracts/blackboard";
import type { SourceResults } from "../host/Renderer";

const CHAT_ID = /^chat_[A-Za-z0-9_-]{1,160}$/;

export interface OpenChat {
  id: string;
  title: string;
  /** True when the view's own state names it. */
  stored: boolean;
}

function find(root: ViewNode, match: (node: ViewNode) => boolean): ViewNode | null {
  const stack: ViewNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (match(node)) return node;
    stack.push(...(node.children ?? []));
  }
  return null;
}

/** The node the composer sends through: its `send` action runs `chats.send`. */
export function chatInputNode(view: BlackboardView | null): ViewNode | null {
  if (view?.kind !== "chat") return null;
  return find(view.root, (node) => node.actions?.send?.op === "chats.send");
}

function chatRows(view: BlackboardView, results: SourceResults | null): Array<{ id: string; title: string }> {
  const list = find(view.root, (node) => node.type === "chat.list" && typeof node.bind?.chats === "string");
  if (!list) return [];
  const data: Record<string, unknown> = { state: view.state ?? {} };
  for (const [name, result] of Object.entries(results ?? {})) if (result.ok) data[name] = result.data;
  const rows = evaluateExpression(list.bind!.chats!, { data });
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const { id, title } = (row ?? {}) as { id?: unknown; title?: unknown };
    return typeof id === "string" && CHAT_ID.test(id) ? [{ id, title: typeof title === "string" && title.trim() ? title.slice(0, 60) : "Chat" }] : [];
  });
}

/** The Chat a chat view has open, or null (not a chat view, or no Chats yet). */
export function openChat(view: BlackboardView | null, results: SourceResults | null): OpenChat | null {
  if (view?.kind !== "chat") return null;
  const named = typeof view.state?.chat === "string" && CHAT_ID.test(view.state.chat) ? view.state.chat : null;
  const rows = chatRows(view, results);
  const id = named ?? rows[0]?.id;
  if (!id) return null;
  return { id, title: rows.find((row) => row.id === id)?.title ?? "Chat", stored: named !== null };
}

/** The owner edit that saves which Chat the view has open. */
export function openChatOps(view: BlackboardView, chatId: string): JsonPatchOp[] {
  return view.state ? [{ op: "add", path: "/state/chat", value: chatId }] : [{ op: "add", path: "/state", value: { chat: chatId } }];
}
