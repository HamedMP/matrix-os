import type { ChatEvent, ChatSession, Item, StreamItem, Turn } from "@mos/contracts";

export type ChatState = {
  readonly seq: number | null;
  readonly session: ChatSession | null;
  readonly turns: readonly Turn[];
  readonly items: readonly Item[];
  readonly hasOlder: boolean;
  readonly synced: boolean;
  readonly needsSnapshot: boolean;
};

export const emptyChat: ChatState = {
  seq: null,
  session: null,
  turns: [],
  items: [],
  hasOlder: false,
  synced: false,
  needsSnapshot: false,
};

const upsert = <T extends { readonly id: string }>(list: readonly T[], next: T): readonly T[] => {
  const index = list.findIndex((entry) => entry.id === next.id);
  if (index === -1) return [...list, next];
  const copy = [...list];
  copy[index] = next;
  return copy;
};

const keepStreamedText = (previous: Item | undefined, next: Item): Item => {
  if (!previous || previous.type !== next.type) return next;
  if (next.type !== "assistant_message" && next.type !== "reasoning") return next;
  if (!("text" in previous) || previous.text.length <= next.text.length) return next;
  return previous.text.startsWith(next.text) ? { ...next, text: previous.text } : next;
};

const applyEvent = (state: ChatState, event: ChatEvent): ChatState => {
  switch (event.type) {
    case "session.updated":
      return { ...state, session: event.session };
    case "turn.updated":
      return { ...state, turns: upsert(state.turns, event.turn) };
    case "item.updated": {
      const previous = state.items.find((item) => item.id === event.item.id);
      return { ...state, items: upsert(state.items, keepStreamedText(previous, event.item)) };
    }
  }
};

const applyDelta = (state: ChatState, frame: Extract<StreamItem, { kind: "text-delta" }>): ChatState => {
  const index = state.items.findIndex((item) => item.id === frame.itemId);
  const item = state.items[index];
  if (!item || (item.type !== "assistant_message" && item.type !== "reasoning")) {
    return { ...state, needsSnapshot: true };
  }
  if (frame.offset > item.text.length) return { ...state, needsSnapshot: true };
  const text = item.text.slice(0, frame.offset) + frame.chunk + item.text.slice(frame.offset + frame.chunk.length);
  if (text === item.text) return { ...state, seq: frame.seq };
  const items = [...state.items];
  items[index] = { ...item, text };
  return { ...state, seq: frame.seq, items };
};

const stale = (state: ChatState, seq: number) => state.seq !== null && seq <= state.seq;

export const applyFrame = (state: ChatState, frame: StreamItem): ChatState => {
  switch (frame.kind) {
    case "snapshot":
      return {
        seq: frame.seq,
        session: frame.session,
        turns: frame.turns,
        items: frame.items,
        hasOlder: frame.hasOlder,
        synced: false,
        needsSnapshot: false,
      };
    case "synced":
      return state.synced ? state : { ...state, synced: true };
    case "event":
      if (stale(state, frame.seq)) return state;
      if (state.seq !== null && frame.seq > state.seq + 1) return { ...state, needsSnapshot: true };
      return { ...applyEvent(state, frame.event), seq: frame.seq };
    case "text-delta":
      if (stale(state, frame.seq)) return state;
      if (state.seq !== null && frame.seq > state.seq + 1) return { ...state, needsSnapshot: true };
      return applyDelta(state, frame);
  }
};

export const applyFrames = (state: ChatState, frames: readonly StreamItem[]): ChatState =>
  frames.reduce((current, frame) => (current.needsSnapshot ? current : applyFrame(current, frame)), state);

export const latestTurn = (state: ChatState): Turn | undefined => state.turns.at(-1);

export const runningTurn = (state: ChatState): Turn | undefined => {
  const turn = latestTurn(state);
  return turn && turn.endedAt === null ? turn : undefined;
};

export const pendingApprovals = (state: ChatState) =>
  state.items.filter((item) => item.type === "approval" && item.state === "pending");
