import {
  AttachmentId,
  ChatSession,
  HarnessStatus,
  ItemId,
  RequestId,
  type SessionId,
  TurnId,
  type ComputerId,
  type ImageAttachment,
  type Item,
  type Selection,
  type StreamItem,
  type Turn,
  type UploadAttachment,
} from "@mos/contracts";
import { ChatError, type ComputerChats } from "./port.ts";

type Thread = {
  session: ChatSession;
  turns: Turn[];
  items: Item[];
  seq: number;
  listeners: Set<(frame: StreamItem) => void>;
};

const now = () => new Date().toISOString();
const missing = () => new ChatError("rejected", "That chat or image is not on this computer.");
const unsupported = async (): Promise<never> => {
  throw new ChatError("unavailable", "This tool needs the desktop app.");
};

export function simulatedChats(computerId: ComputerId): ComputerChats {
  const threads = new Map<SessionId, Thread>();
  const images = new Map<AttachmentId, { meta: ImageAttachment; input: UploadAttachment }>();
  const thread = (id: SessionId) => {
    const found = threads.get(id);
    if (!found) throw missing();
    return found;
  };
  const emit = (chat: Thread, frame: StreamItem) => {
    for (const listener of chat.listeners) listener(frame);
  };
  const publish = (chat: Thread) => {
    chat.seq++;
    emit(chat, {
      kind: "snapshot",
      seq: chat.seq,
      session: chat.session,
      turns: [...chat.turns],
      items: [...chat.items],
      hasOlder: false,
    });
    emit(chat, { kind: "synced" });
  };
  const update = (chat: Thread, status: Turn["status"], ended = false) => {
    const turn = chat.turns.at(-1);
    if (!turn || turn.endedAt) throw missing();
    chat.turns[chat.turns.length - 1] = { ...turn, status, endedAt: ended ? now() : null };
    chat.session = {
      ...chat.session,
      updatedAt: now(),
      status: ended ? "done" : status === "waiting" ? "needs-you" : "working",
    };
    publish(chat);
  };
  const respond = (chat: Thread, text: string) => {
    const turn = chat.turns.at(-1);
    if (!turn) throw missing();
    const id = ItemId.parse("itm_" + crypto.randomUUID());
    const item = { id, sessionId: chat.session.id, turnId: turn.id, type: "assistant_message" as const, text: "" };
    chat.items.push(item);
    update(chat, "running");
    let offset = 0;
    const stream = () => {
      if (chat.turns.at(-1)?.id !== turn.id || chat.turns.at(-1)?.endedAt) return;
      const chunk = text.slice(offset, offset + 5);
      if (!chunk) return update(chat, "completed", true);
      const next = { ...item, text: text.slice(0, offset + chunk.length) };
      chat.items[chat.items.length - 1] = next;
      emit(chat, { kind: "event", seq: ++chat.seq, event: { type: "item.updated", item: next } });
      offset += chunk.length;
      setTimeout(stream, 50);
    };
    setTimeout(stream, 50);
  };
  const send = (chat: Thread, selection: Selection, text: string, attachments: readonly AttachmentId[]) => {
    const sessionId = chat.session.id;
    const turnId = TurnId.parse("trn_" + crypto.randomUUID());
    const meta = attachments.map((id) => {
      const image = images.get(id);
      if (!image) throw missing();
      return image.meta;
    });
    if (chat.turns.some((turn) => !turn.endedAt)) throw new ChatError("rejected", "A turn is already running.");
    chat.turns.push({
      id: turnId,
      sessionId,
      selection,
      status: "starting",
      startedAt: now(),
      endedAt: null,
      failure: null,
      usage: null,
    });
    chat.items.push({
      id: ItemId.parse("itm_" + crypto.randomUUID()),
      sessionId,
      turnId,
      type: "user_message",
      text,
      attachments: meta,
    });
    if (/\b(command|pwd)\b/i.test(text)) {
      chat.items.push({
        id: ItemId.parse("itm_" + crypto.randomUUID()),
        sessionId,
        turnId,
        type: "approval",
        requestId: RequestId.parse("req_" + crypto.randomUUID()),
        command: "pwd",
        state: "pending",
      });
      update(chat, "waiting");
    } else respond(chat, `Simulated reply from ${selection.harness} in ${chat.session.cwd ?? "~"}.`);
    return { sessionId, turnId };
  };
  return {
    availability: "available",
    harnesses: async () =>
      ["claude-code", "codex"].map((harness) =>
        HarnessStatus.parse({
          harness,
          computerId,
          state: "ready",
          binary: null,
          version: null,
          models: [
            {
              id: harness === "codex" ? "gpt-6-luna" : "claude-haiku-5-5",
              name: harness === "codex" ? "GPT-6 Luna" : "Claude Haiku 5.5",
              efforts: ["low", "medium", "high"],
            },
          ],
          capabilities: {
            streamsText: true,
            streamsReasoning: false,
            interrupt: true,
            resume: true,
            queue: false,
            steer: false,
            approvals: { commands: true, fileChanges: false },
            rollbackConversation: false,
            modelSwitchInSession: true,
            efforts: ["low", "medium", "high"],
          },
        }),
      ),
    listSessions: async () => Array.from(threads.values(), (t) => t.session),
    startChat: async (input) => {
      if (input.computerId !== computerId) throw missing();
      const session = ChatSession.parse({
        id: "ses_" + crypto.randomUUID(),
        kind: "chat",
        computerId,
        projectId: input.projectId,
        title: input.text.slice(0, 60) || "Image",
        harness: input.selection.harness,
        accountId: input.selection.accountId,
        branch: null,
        status: "working",
        updatedAt: now(),
        cwd: input.cwd,
        parentId: input.forkFrom,
      });
      const chat: Thread = { session, turns: [], items: [], seq: 0, listeners: new Set() };
      const ref = send(chat, input.selection, input.text, input.attachments);
      threads.set(session.id, chat);
      return ref;
    },
    sendMessage: async (input) => send(thread(input.sessionId), input.selection, input.text, input.attachments),
    stopTurn: async (input) => {
      const chat = thread(input.sessionId);
      if (chat.turns.at(-1)?.id !== input.turnId) throw missing();
      chat.items = chat.items.map((i) =>
        i.type === "approval" && i.state === "pending" ? { ...i, state: "cancelled" } : i,
      );
      update(chat, "interrupted", true);
    },
    retryTurn: async (input) => {
      const chat = thread(input.sessionId);
      const message = chat.items.find((i) => i.turnId === input.turnId && i.type === "user_message");
      if (message?.type !== "user_message") throw missing();
      return send(
        chat,
        input.selection,
        message.text,
        message.attachments.map((a) => a.id),
      );
    },
    answerRequest: async (input) => {
      const chat = thread(input.sessionId);
      const index = chat.items.findIndex((i) => i.type === "approval" && i.requestId === input.requestId);
      const item = chat.items[index];
      if (item?.type !== "approval" || item.state !== "pending") throw missing();
      const approved = input.decision === "approve";
      chat.items[index] = { ...item, state: approved ? "approved" : "denied" };
      respond(chat, approved ? `Simulated working folder: ${chat.session.cwd ?? "~"}` : "Command denied.");
    },
    subscribe: (id, { onItem }) => {
      const chat = threads.get(id);
      if (!chat) return () => undefined;
      chat.listeners.add(onItem);
      onItem({
        kind: "snapshot",
        seq: chat.seq,
        session: chat.session,
        turns: [...chat.turns],
        items: [...chat.items],
        hasOlder: false,
      });
      onItem({ kind: "synced" });
      return () => chat.listeners.delete(onItem);
    },
    uploadAttachment: async (input) => {
      const id = AttachmentId.parse("att_" + crypto.randomUUID());
      const meta = { id, name: input.name, mimeType: input.mimeType, sizeBytes: atob(input.data).length };
      images.set(id, { meta, input });
      return meta;
    },
    readAttachment: async (id) => {
      const image = images.get(id);
      if (!image) throw missing();
      return image.input;
    },
    commands: unsupported,
    searchFiles: unsupported,
    readDiff: unsupported,
  };
}
