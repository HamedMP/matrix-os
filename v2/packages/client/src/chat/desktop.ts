import {
  AttachmentData,
  ChatSession,
  type ComputerId,
  DiffResult,
  HarnessCommands,
  HarnessStatus,
  ImageAttachment,
  SearchFilesResult,
  SessionId,
  TurnId,
  type StreamItem,
} from "@mos/contracts";

import {
  ChatError,
  chatPortMessage,
  type ChatSubscription,
  type ComputerChats,
  type DesktopChatBridge,
} from "./port.ts";
import { createRpc } from "./rpc.ts";

type Schema<T> = {
  readonly safeParse: (raw: unknown) => { readonly success: true; readonly data: T } | { readonly success: false };
};

const field = (raw: unknown, key: string): unknown =>
  typeof raw === "object" && raw !== null && key in raw ? Reflect.get(raw, key) : undefined;

const decode = <T>(schema: Schema<T>, raw: unknown, what: string): T => {
  const result = schema.safeParse(raw);
  if (!result.success) throw new ChatError("rejected", `The chat engine sent a bad ${what}.`);
  return result.data;
};

const parseTurn = (raw: unknown) => {
  const sessionId = SessionId.safeParse(field(raw, "sessionId"));
  const turnId = TurnId.safeParse(field(raw, "turnId"));
  if (!sessionId.success || !turnId.success) throw new ChatError("rejected", "The chat engine sent a bad reply.");
  return { sessionId: sessionId.data, turnId: turnId.data };
};

const requestPort = (bridge: DesktopChatBridge) =>
  new Promise<MessagePort>((resolve) => {
    const id = crypto.randomUUID();
    const adopt = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      if (field(event.data, "type") !== chatPortMessage || field(event.data, "id") !== id) return;
      const [port] = event.ports;
      if (!port) return;
      window.removeEventListener("message", adopt);
      resolve(port);
    };
    window.addEventListener("message", adopt);
    bridge.requestPort(id);
  });

export const createDesktopChats = (bridge: DesktopChatBridge, computerId: ComputerId): ComputerChats => {
  const rpc = createRpc(requestPort(bridge), computerId);
  const subscriptions = new Map<SessionId, ChatSubscription>();

  const open = (sessionId: SessionId, subscription: ChatSubscription) =>
    rpc.request("subscribe", { sessionId, afterSeq: subscription.afterSeq() }).catch((error: unknown) => {
      if (!(error instanceof ChatError)) throw error;
      console.warn("chat: subscribe failed", error.reason);
    });

  rpc.onStream((sessionId: SessionId, item: StreamItem) => {
    const session =
      item.kind === "snapshot"
        ? item.session
        : item.kind === "event" && item.event.type === "session.updated"
          ? item.event.session
          : null;
    if (session && (session.computerId !== computerId || session.id !== sessionId)) return;
    subscriptions.get(sessionId)?.onItem(item);
  });
  rpc.onRestart(() => {
    for (const [sessionId, subscription] of subscriptions) void open(sessionId, subscription);
  });

  return {
    availability: "available",
    harnesses: async () => {
      const raw = await rpc.request("harnesses", { computerId }, 45_000);
      const parsed = HarnessStatus.array().max(16).safeParse(raw);
      if (!parsed.success || parsed.data.some((h) => h.computerId !== computerId))
        throw new ChatError("rejected", "The chat engine sent a bad harness list.");
      return parsed.data;
    },
    startChat: async (input) => {
      if (input.computerId !== computerId) throw new ChatError("rejected", "Wrong computer.");
      return parseTurn(await rpc.request("startChat", input));
    },
    sendMessage: async (input) => parseTurn(await rpc.request("sendMessage", { ...input, intent: "turn" })),
    retryTurn: async (input) => parseTurn(await rpc.request("retryTurn", input)),
    stopTurn: async (turn) => {
      await rpc.request("stopTurn", turn);
    },
    answerRequest: async (input) => {
      await rpc.request("answerRequest", input);
    },
    listSessions: async () =>
      decode(ChatSession.array().max(2000), await rpc.request("listSessions", { computerId }), "chat list").filter(
        (s) => s.computerId === computerId,
      ),
    uploadAttachment: async (input) =>
      decode(ImageAttachment, await rpc.request("uploadAttachment", input, 60_000), "attachment"),
    readAttachment: async (id) => decode(AttachmentData, await rpc.request("readAttachment", { id }), "attachment"),
    commands: async (input) => decode(HarnessCommands, await rpc.request("commands", input, 20_000), "command list"),
    searchFiles: async (cwd, query) =>
      decode(SearchFilesResult, await rpc.request("searchFiles", { cwd, query }, 15_000), "file list"),
    readDiff: async (cwd) => decode(DiffResult, await rpc.request("readDiff", { cwd }, 20_000), "diff"),
    subscribe: (sessionId, subscription) => {
      subscriptions.set(sessionId, subscription);
      void open(sessionId, subscription);
      return () => {
        if (subscriptions.get(sessionId) !== subscription) return;
        subscriptions.delete(sessionId);
        rpc.request("unsubscribe", { sessionId }).catch((error: unknown) => {
          if (!(error instanceof ChatError)) throw error;
          console.warn("chat: unsubscribe failed", error.reason);
        });
      };
    },
  };
};
