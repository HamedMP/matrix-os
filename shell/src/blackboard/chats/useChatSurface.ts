"use client";

/**
 * What the blackboard surface needs from Chats (spec 2797 → `kind: chat`
 * views): the composer's props (the open Chat as its input, unless a block is
 * picked to change), the trust prompt to draw and where its answer goes, the
 * system button's Chats, Settings and Home entries, and a fixed message on
 * failure.
 */
import type { TrustAnswer, TrustRequest } from "../host/types";
import { useOpenView } from "../host/open-view";
import type { SystemPlaces } from "../host/SystemButton";
import { useBuiltinView } from "../host/useBuiltinView";
import { chatComposer, type TalkProps } from "./composer";
import { useChatView, type ChatViewInput } from "./useChatView";

export interface ChatSurfaceInput extends ChatViewInput {
  /** A block is picked to change: the composer talks to Matrix about it. */
  picking: boolean;
  talk: TalkProps;
  compose: { trust: TrustRequest | null; answerTrust(id: string, answer: TrustAnswer): void };
}

export interface ChatSurface {
  talk: TalkProps;
  trust: TrustRequest | null;
  onTrustAnswer(id: string, answer: TrustAnswer): void;
  places: SystemPlaces;
  notice: string | null;
}

export function useChatSurface({ picking, talk, compose, ...input }: ChatSurfaceInput): ChatSurface {
  const chat = useChatView(input);
  const builtin = useBuiltinView(input.gatewayUrl);
  const away = useOpenView((state) => state.opened !== null);
  const goHome = useOpenView((state) => state.home);
  return {
    talk: chatComposer(picking ? null : chat.input, talk),
    trust: chat.trust(compose.trust),
    onTrustAnswer: (id, answer) => {
      if (!chat.answer(id, answer)) compose.answerTrust(id, answer);
    },
    places: { chats: () => builtin.open("chats"), settings: (fallback) => builtin.open("settings", fallback), ...(away ? { home: goHome } : {}) },
    notice: builtin.notice ?? chat.notice,
  };
}
