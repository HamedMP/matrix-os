import { ChatError, runningTurn, type ChatsPort, type ChatState, type SendMessageInput } from "@mos/client/chat";
import { AttachmentId, Selection, SessionId, type TurnId } from "@mos/contracts";
import { z } from "zod";

const queued = z.object({
  sessionId: SessionId,
  text: z.string().max(128000),
  selection: Selection,
  attachments: AttachmentId.array().max(8),
  clientRequestId: z.uuid(),
});
const stored = z.array(queued).max(64);

export type FollowUps = {
  readonly items: readonly SendMessageInput[];
  readonly paused: string | null;
  readonly sending: boolean;
  readonly waitingFor: TurnId | null;
};

const empty: FollowUps = { items: [], paused: null, sending: false, waitingFor: null };
type StoragePort = { read: () => string | null; write: (data: string) => void };

export class FollowUpQueue {
  private entries = new Map<SessionId, FollowUps>();
  private listeners = new Set<() => void>();
  private storage: StoragePort;

  constructor(storage: StoragePort) {
    this.storage = storage;
    try {
      const data: unknown = JSON.parse(storage.read() ?? "[]");
      for (const item of stored.safeParse(data).data ?? []) {
        const previous = this.get(item.sessionId);
        this.entries.set(item.sessionId, {
          ...previous,
          items: [...previous.items, item],
          paused: "Paused after reload",
        });
      }
    } catch (error) {
      if (!(error instanceof SyntaxError || error instanceof DOMException)) throw error;
    }
  }

  get = (id: SessionId) => this.entries.get(id) ?? empty;
  snapshot = () => this.entries;

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };

  private update(id: SessionId, changes: Partial<FollowUps>) {
    const value = { ...this.get(id), ...changes };
    const next = new Map(this.entries);
    if (value.items.length) next.set(id, value);
    else next.delete(id);
    const all = [...next.values()].flatMap((entry) => entry.items);
    if (all.length > 64) return false;
    try {
      this.storage.write(JSON.stringify(all));
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (changes.items && changes.items.length >= this.get(id).items.length) return false;
    }
    this.entries = next;
    for (const listener of this.listeners) listener();
    return true;
  }

  add(item: SendMessageInput) {
    const current = this.get(item.sessionId);
    if (current.items.length >= 12) return false;
    return this.update(item.sessionId, { items: [...current.items, item] });
  }

  change(item: SendMessageInput, text: string | null) {
    const current = this.get(item.sessionId);
    if (current.sending || !current.items.includes(item)) return false;
    const items = current.items.flatMap((other) =>
      other !== item ? [other] : text === null ? [] : [{ ...item, text, clientRequestId: crypto.randomUUID() }],
    );
    return this.update(item.sessionId, { items });
  }

  pause(id: SessionId, reason: string) {
    const current = this.get(id);
    if (current.items.length && !current.paused) this.update(id, { paused: reason });
  }

  async advance(id: SessionId, state: ChatState, port: Pick<ChatsPort, "sendMessage">, resume = false) {
    const current = this.get(id);
    const item = current.items[0];
    const latest = state.turns.at(-1);
    if (
      !item ||
      current.sending ||
      (current.paused && !resume) ||
      !state.synced ||
      state.session?.id !== id ||
      !latest ||
      runningTurn(state)
    )
      return;
    if (current.waitingFor && !state.turns.some((turn) => turn.id === current.waitingFor)) return;
    if (!resume && latest.status !== "completed") {
      this.pause(id, "Previous turn stopped");
      return;
    }
    this.update(id, { sending: true, paused: null });
    try {
      const { turnId } = await port.sendMessage(item);
      const remaining = this.get(id).items.slice(1);
      this.update(id, { sending: false, items: remaining, waitingFor: turnId });
    } catch (error) {
      this.update(id, { sending: false, paused: "Could not confirm delivery" });
      if (!(error instanceof ChatError)) throw error;
    }
  }
}
