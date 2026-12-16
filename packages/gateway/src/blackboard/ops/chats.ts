/**
 * `chats.list`, `chats.stream`, `chats.send` and `chats.approve`, backed by
 * the canonical Chat service behind `/api/chats` (spec 2797 → Operations to
 * add). Rows are projected flat; provider bindings, folders and tool output
 * never reach a view.
 *
 * `chats.send` writes only into an existing Chat, with that Chat's own model
 * and the modes of its latest run, so a view can never choose a stronger
 * permission mode than the owner already used there.
 *
 * `chats.stream` opens with a bounded snapshot, then follows the Chat outbox:
 * a committed run or turn event for that Chat and owner re-reads the Chat
 * (debounced) and forwards each newly committed message once.
 */
import { randomUUID } from "node:crypto";
import type { AppOsInput } from "@matrix-os/contracts/app-os";
import type { CanonicalChatRouteService } from "../../chat/routes.js";
import { ownerHttpInputProvenance } from "../../chat/owner-http-input.js";
import { chatOwner, errorName, OpError, type CallHandler, type OpContext, type SubscribeHandler } from "./types.js";

/** The canonical Chat repository's outbox: every committed Chat event, for every owner. */
export interface ChatOutboxPort {
  registerOutboxSink(sink: (input: { owner: { type: string; ownerId?: string }; event: { chatId: string; eventType: string } }) => void): { dispose(): void };
}
export type ChatsPort = Pick<CanonicalChatRouteService, "list" | "getDetail" | "admitTurn" | "submitApproval"> & Partial<ChatOutboxPort>;

const DEFAULT_LIMIT = 50;
const MAX_TEXT = 8_000;
const REFRESH_DEBOUNCE_MS = 250;
/** Message ids one stream remembers so each is forwarded once. */
const MAX_SEEN = 500;
const LIVE_EVENTS = new Set(["turn.accepted", "run.message", "run.completed", "run.failed", "run.aborted"]);

interface RecordLike {
  chat: {
    id: string; title: string; lifecycle: string; attention: string; messageCount: number;
    lastMessagePreview?: string; updatedAt: string; activityAt?: string;
    revision: number; currentSelection?: unknown;
  };
  activeRun?: { status: string };
}

interface MessageLike {
  id: string; chatId: string; role: string; createdAt: string; state?: string;
  parts: ReadonlyArray<{ type: string; text?: unknown }>;
}

function chatRow(record: RecordLike) {
  return {
    id: record.chat.id,
    title: record.chat.title,
    preview: (record.chat.lastMessagePreview ?? "").slice(0, 280),
    lifecycle: record.chat.lifecycle,
    attention: record.chat.attention,
    status: record.activeRun?.status ?? "idle",
    messageCount: record.chat.messageCount,
    updatedAt: record.chat.activityAt ?? record.chat.updatedAt,
  };
}

/** Text parts only: tool calls, files and approvals are left out. */
function messageRow(message: MessageLike) {
  const text = message.parts.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("");
  return { id: message.id, chatId: message.chatId, role: message.role, text: text.slice(0, MAX_TEXT), at: message.createdAt };
}

function requestId(given: string | undefined): string {
  return given ?? `req_${randomUUID().replaceAll("-", "")}`;
}

export function chatsOperations(port: ChatsPort | undefined): Record<string, CallHandler | SubscribeHandler> {
  const chats = (): ChatsPort => {
    if (!port) throw new OpError("unavailable");
    return port;
  };
  const detail = async (ctx: OpContext, chatId: string, limit: number) => {
    const found = await chats().getDetail(chatOwner(ctx), chatId, { limit });
    if (!found) throw new OpError("not_found");
    return found;
  };

  return {
    "chats.list": {
      kind: "call",
      run: async (input: AppOsInput<"chats.list">, ctx) => {
        const page = await chats().list(chatOwner(ctx), {
          limit: input.limit ?? DEFAULT_LIMIT,
          ...(input.lifecycle ? { lifecycle: input.lifecycle } : {}),
          ...(input.unreadOnly === undefined ? {} : { unreadOnly: input.unreadOnly }),
        });
        return (page.items as unknown as RecordLike[]).map(chatRow);
      },
    },
    "chats.stream": {
      kind: "subscribe",
      open: async (input: AppOsInput<"chats.stream">, ctx, sink) => {
        const limit = input.limit ?? DEFAULT_LIMIT;
        const read = async () => (await detail(ctx, input.chatId, limit)).messages as unknown as MessageLike[];
        const snapshot = (await read()).map(messageRow).slice(-100);
        sink.event({ type: "snapshot", messages: snapshot });
        if (!port?.registerOutboxSink) return { close: () => undefined };

        const seen = new Set(snapshot.map((message) => message.id));
        let closed = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const refresh = async () => {
          for (const message of await read()) {
            if (closed || seen.has(message.id) || (message.state !== undefined && message.state !== "committed")) continue;
            seen.add(message.id);
            if (seen.size > MAX_SEEN) seen.delete(seen.values().next().value!);
            sink.event({ type: "message", message: messageRow(message) });
          }
        };
        const registration = port.registerOutboxSink(({ owner, event }) => {
          if (closed || event.chatId !== input.chatId || owner.type !== "personal" || owner.ownerId !== ctx.principal.userId) return;
          if (event.eventType === "chat.deleted") {
            stop();
            sink.close("closed");
            return;
          }
          if (!LIVE_EVENTS.has(event.eventType) || timer) return;
          timer = setTimeout(() => {
            timer = undefined;
            refresh().catch((error: unknown) => console.warn("[blackboard/ops] chat stream refresh failed", errorName(error)));
          }, REFRESH_DEBOUNCE_MS);
          timer.unref?.();
        });
        function stop() {
          closed = true;
          if (timer) clearTimeout(timer);
          timer = undefined;
          registration.dispose();
        }
        return { close: stop };
      },
    },
    "chats.send": {
      kind: "call",
      run: async (input: AppOsInput<"chats.send">, ctx) => {
        const found = await detail(ctx, input.chatId, 1);
        const record = found.record as unknown as RecordLike;
        const latest = found.runs.at(-1);
        const selection = record.chat.currentSelection ?? latest?.selection;
        // A Chat that never ran has no model or modes to reuse; the view may not pick them.
        if (!selection || !latest) throw new OpError("conflict");
        const owner = chatOwner(ctx);
        const admitted = await chats().admitTurn(ctx.principal, owner, input.chatId, {
          clientRequestId: requestId(input.requestId),
          baseRevision: record.chat.revision,
          parts: [{ type: "text", text: input.text }],
          selection,
          interactionMode: latest.interactionMode,
          permissionMode: latest.permissionMode,
        } as Parameters<ChatsPort["admitTurn"]>[3], ownerHttpInputProvenance(ctx.principal, owner));
        return { turnId: admitted.turn.id };
      },
    },
    "chats.approve": {
      kind: "call",
      // The host still shows its own prompt for each press (spec → Host-drawn surfaces).
      run: async (input: AppOsInput<"chats.approve">, ctx) => {
        await chats().submitApproval(chatOwner(ctx), input.chatId, input.runId, input.approvalId, {
          clientRequestId: requestId(input.requestId),
          decision: input.decision,
        } as Parameters<ChatsPort["submitApproval"]>[4]);
        return { ok: true };
      },
    },
  };
}
