import type { ChatState } from "@mos/client/chat";
import type { Approval, Failure, ImageAttachment, Item, ToolCall, Turn } from "@mos/contracts";

export type Notice = Extract<Item, { type: "notice" }>;

export type WorkEntry =
  | { readonly kind: "tool"; readonly id: string; readonly call: ToolCall }
  | { readonly kind: "thought"; readonly id: string; readonly text: string }
  | { readonly kind: "note"; readonly id: string; readonly text: string }
  | { readonly kind: "approval"; readonly id: string; readonly approval: Approval };

export type TurnView = {
  readonly turn: Turn;
  readonly prompt: string | null;
  readonly directions?: readonly { id: string; text: string }[];
  readonly images: readonly ImageAttachment[];
  readonly notices: readonly Notice[];
  readonly work: readonly WorkEntry[];
  readonly answer: { readonly id: string; readonly text: string } | null;
  readonly asking: readonly Approval[];
  readonly failure: Failure | null;
  readonly running: boolean;
  readonly steps: number;
  readonly elapsedMs: number | null;
};

export const formatDuration = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

const elapsed = (turn: Turn) => (turn.endedAt ? Date.parse(turn.endedAt) - Date.parse(turn.startedAt) : null);

const workOf = (item: Item): WorkEntry | null => {
  switch (item.type) {
    case "tool_call":
      return { kind: "tool", id: item.id, call: item };
    case "reasoning":
      return item.text.trim() ? { kind: "thought", id: item.id, text: item.text } : null;
    case "assistant_message":
      return item.text.trim() ? { kind: "note", id: item.id, text: item.text } : null;
    case "approval":
      return item.state === "pending" ? null : { kind: "approval", id: item.id, approval: item };
    case "user_message":
    case "error":
    case "notice":
      return null;
  }
};

const viewOf = (turn: Turn, items: readonly Item[]): TurnView => {
  const prompt = items.find((item) => item.type === "user_message");
  const running = turn.endedAt === null;
  const lastText = items.findLastIndex((item) => item.type === "assistant_message" && item.text.trim() !== "");
  const lastWork = items.findLastIndex((item) => item.type === "tool_call" || item.type === "approval");
  const answerIndex = lastText > lastWork || (!running && lastText !== -1) ? lastText : -1;
  const answerItem = items[answerIndex];
  const answer = answerItem?.type === "assistant_message" ? { id: answerItem.id, text: answerItem.text } : null;
  const work = items.flatMap((item, index) => (index === answerIndex ? [] : (workOf(item) ?? [])));
  return {
    turn,
    prompt: prompt?.type === "user_message" && prompt.text.trim() ? prompt.text : null,
    directions: items.filter((i) => i.type === "user_message").slice(1),
    images: prompt?.type === "user_message" ? prompt.attachments : [],
    notices: items.filter((item): item is Notice => item.type === "notice"),
    work,
    answer,
    asking: items.filter((item): item is Approval => item.type === "approval" && item.state === "pending"),
    failure: turn.failure,
    running,
    steps: work.filter((entry) => entry.kind === "tool").length,
    elapsedMs: elapsed(turn),
  };
};

export const deriveTurns = (state: ChatState): readonly TurnView[] => {
  const byTurn = new Map<string, Item[]>();
  for (const item of state.items) {
    const list = byTurn.get(item.turnId);
    if (list) list.push(item);
    else byTurn.set(item.turnId, [item]);
  }
  return state.turns.map((turn) => viewOf(turn, byTurn.get(turn.id) ?? []));
};

export const workSummary = (view: TurnView) => {
  const duration = view.elapsedMs === null ? null : formatDuration(view.elapsedMs);
  if (view.turn.status === "interrupted")
    return duration ? `You stopped after ${duration}` : "You stopped this response";
  if (view.running) return "Working";
  return duration ? `Worked for ${duration}` : "Worked";
};

export const stepsLabel = (steps: number) => (steps === 1 ? "1 step" : `${steps} steps`);
