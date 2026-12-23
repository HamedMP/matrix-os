import { useEffect, useRef, type ComponentProps, type ReactElement } from "react";
import type { Button as SwiftUIButton } from "@expo/ui/swift-ui";
import { Share, type AccessibilityActionEvent, type PressableProps } from "react-native";
import * as Haptics from "expo-haptics";

import { copyToClipboard } from "@/lib/copy-to-clipboard";
import { showToast } from "@/lib/toast";

export type ChatMenuAction =
  | { id: "copy-text" | "copy-chat-id"; label: string; onSelect: () => void }
  // iOS hands `text` to the system's own Share row; Android's `onSelect` opens the share sheet.
  | { id: "share"; label: string; text: string; onSelect: () => void }
  | ItemMenuAction;

/** One of an item's own actions, such as Rename or Delete, in the menu a long press on its row opens. */
export interface ItemMenuAction {
  id: "item";
  /** Tells the item's actions apart. */
  key: string;
  label: string;
  /** Its SF Symbol in the iOS menu. */
  systemImage: NonNullable<ComponentProps<typeof SwiftUIButton>["systemImage"]>;
  /** Drawn in red, as an action that removes something. */
  destructive?: boolean;
  /** Shown, but cannot be chosen now. */
  disabled?: boolean;
  onSelect: () => void;
}

export type ChatMenuActionId = ChatMenuAction["id"];

/**
 * How what the menu opens on sits in its row: across the whole row, or at
 * its own size against the row's end (its styles may cap it at a share of the
 * row). iOS lifts exactly this area out of the screen as the menu opens.
 */
export type ChatMenuFit = "fill" | "end";

/** What draws the menu: a native context menu on iOS, an alert elsewhere. */
export interface ChatMenuTriggerProps {
  /** Heads the menu where the platform shows a title: "Message" or "Chat". */
  title: string;
  /** At least one. */
  actions: readonly ChatMenuAction[];
  /** Says, inside the menu, why some of it cannot be chosen now. */
  note?: string;
  /** Called as the menu opens. */
  onOpen: () => void;
  fit: ChatMenuFit;
  /** The corners of what is lifted, matching what it draws. */
  cornerRadius: number;
  /** Room left around the content inside what is lifted. It does not move the content on screen. */
  inset: number;
  /**
   * Fills what is lifted when the content has no background of its own. iOS
   * draws the lift's shadow behind it, which shows through anything clear.
   */
  backgroundColor?: string;
  /** What a long press opens the menu on. */
  children: ReactElement<PressableProps>;
}

interface MenuTarget {
  chatId: string | null;
  text: string | null;
}

// The latest copy or share chosen from any chat menu. Only its result is
// shown, so a slow earlier one cannot replace it.
let latestAttempt = 0;

/** What a person can do with a chat of theirs, beside copying its ID. */
export interface ChatManageMenu {
  actions: readonly ItemMenuAction[];
  /** Why some of them cannot be chosen now. */
  note?: string;
}

/** Desktop's order: what removes the chat comes last, after Copy chat ID. */
export function withManageActions(actions: readonly ChatMenuAction[], manage: ChatManageMenu | undefined): readonly ChatMenuAction[] {
  if (!manage) return actions;
  const removes = (action: ItemMenuAction) => action.destructive === true;
  return [...manage.actions.filter((action) => !removes(action)), ...actions, ...manage.actions.filter(removes)];
}

/** Tells a menu's actions apart. */
export function chatMenuActionKey(action: ChatMenuAction): string {
  return action.id === "item" ? action.key : action.id;
}

/**
 * The menu's actions for a screen reader, which offers them on the row itself:
 * VoiceOver and TalkBack users then need no long press. For the rows of items;
 * a message keeps its menu alone.
 */
export function menuAccessibilityProps(actions: readonly ChatMenuAction[]) {
  const offered = actions.filter((action) => action.id !== "item" || !action.disabled);
  if (!offered.some((action) => action.id === "item")) return {};
  return {
    accessibilityActions: offered.map((action) => ({ name: chatMenuActionKey(action), label: action.label })),
    onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) => {
      offered.find((action) => chatMenuActionKey(action) === nativeEvent.actionName)?.onSelect();
    },
  };
}

/** A light tap of feedback as the menu opens. */
export function chatMenuOpenHaptic(): void {
  void Promise.resolve(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)).catch((error: unknown) => {
    console.warn("[chat] Menu haptic unavailable", error instanceof Error ? error.name : "UnknownError");
  });
}

/**
 * The menu's actions for one message, or for a chat as a whole when there is
 * no text: Copy text and Share for the text, Copy chat ID for a chat that exists.
 */
export function useChatMenuActions(chatId: string | null, text: string | null): ChatMenuAction[] {
  // What is on screen now. A menu opened for something that has since changed
  // or gone does nothing, so it cannot copy the wrong chat's ID.
  const shown = useRef<MenuTarget | null>(null);
  useEffect(() => {
    shown.current = { chatId, text };
    return () => { shown.current = null; };
  }, [chatId, text]);

  // Each action checks, when chosen, that its message is still the one shown,
  // and again before it tells the person how it went.
  const ifShown = (run: (current: () => boolean) => Promise<void>) => () => {
    const isShown = () => shown.current?.chatId === chatId && shown.current?.text === text;
    if (!isShown()) return;
    const attempt = ++latestAttempt;
    void run(() => attempt === latestAttempt && isShown());
  };
  return [
    ...(text ? [
      { id: "copy-text" as const, label: "Copy text", onSelect: ifShown((current) => copy(text, "text", current)) },
      { id: "share" as const, label: "Share", text, onSelect: ifShown((current) => share(text, current)) },
    ] : []),
    ...(chatId ? [
      {
        id: "copy-chat-id" as const,
        label: "Copy chat ID",
        onSelect: ifShown((current) => copy(chatId, "chat ID", current)),
      },
    ] : []),
  ];
}

/** `current` says whether the result still belongs on screen. */
async function copy(value: string, what: "text" | "chat ID", current: () => boolean) {
  await copyToClipboard(value, {
    copied: what === "text" ? "Text copied" : "Chat ID copied",
    failed: `Could not copy ${what}. Try again.`,
  }, current);
}

async function share(text: string, current: () => boolean) {
  try {
    await Share.share({ message: text });
  } catch (error: unknown) {
    console.warn("[chat] Share failed", error instanceof Error ? error.name : "UnknownError");
    if (current()) showToast("Could not share. Try again.", "error");
  }
}
