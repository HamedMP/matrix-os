import type { TranscriptMessage } from "../lib/canonical-chat-transcript";

const NONE: never[] = [];
const unchanged = (messages: TranscriptMessage[]) => messages;
const offerNothing = () => NONE;

/** Stands in for `useChatBranching` in suites that mock the chat's query hooks: no branch actions, no marker. */
export function inertChatBranching() {
  const branching = { actionsFor: offerNothing, withMarker: unchanged, undo: jest.fn(), undoing: false };
  return { useChatBranching: () => branching };
}

const noMemory = { view: null, setSave: () => undefined, saving: false };

/** Stands in for `useChatMemory` in suites that mock the chat's query hooks: no Memory button. */
export function inertChatMemory() {
  return { useChatMemory: () => noMemory };
}
