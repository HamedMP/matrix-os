"use client";
import type { ComponentProps, ReactNode } from "react";
import { AtIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Button, ChatComposerSelect, ChatSpeechInputButton, ComposerContextRow, DictationUnavailableButton, studioPermissionModeLabel, chatSpeechControlVisible } from "@matrix-os/ui";
import { ChatDictationMicButton, type ChatDictationController } from "@matrix-os/ui/chat/dictation";
import { SHELL_Z_INDEX } from "@/lib/shell-layering";
import type { useChatProviderState } from "../chat-app-provider-setup";

/** Figma 3b.2 composer placeholder, as on Electron Desktop's Studio composer. */
export const STUDIO_CHAT_PLACEHOLDER = "Ask anything. @ files, / commands";

/** Studio composer options for the Web ChatInput; absent keeps the shipped composer. */
export interface WebStudioComposer {
  /** The project · branch · computer · permission row under the card. */
  contextRow?: ReactNode;
  /** The active run takes same-run steering (Figma 5.12 Steer now); the per-row Steer now reads the same value. */
  steerAvailable?: boolean;
  /**
   * Set only while this chat is the active tab with its transcript mounted: a composer-focus request for it (Inbox
   * Reply, `openTab(chat, { composerFocus: true })`) focuses this composer.
   */
  focusChatId?: string;
  /**
   * Set while this Chat is the active Studio tab: the composer binds the Chat keys (Esc stops the run, ⌘⇧M opens the
   * model picker; Figma 3b.12) and lists them in the shortcut sheet. `openModelPicker` is unset without a picker.
   */
  keys?: { openModelPicker?: () => void };
}

/** Studio's `@` control: starts a mention so the composer's own picker opens. */
export function WebStudioAddContextButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Button type="button" tone="studio" variant="ghost" size="icon" aria-label="Add context" title="Add context"
      className="size-7 px-0" disabled={disabled} onClick={onClick}>
      <HugeiconsIcon icon={AtIcon} size={15} strokeWidth={1.5} aria-hidden />
    </Button>
  );
}

/**
 * Studio keeps the mic before Send (R10); without speech input it says why it cannot listen. With 18.2's dictation
 * on (`studio_v2_voice`), the mic holds to dictate into the draft instead.
 */
export function WebStudioMicButton({ dictation, ...props }: ComponentProps<typeof ChatSpeechInputButton> & { dictation?: ChatDictationController | null }) {
  if (dictation) return <ChatDictationMicButton dictation={dictation} disabled={props.disabled} />;
  return chatSpeechControlVisible(props.speech) ? <ChatSpeechInputButton {...props} /> : <DictationUnavailableButton />;
}

/**
 * The row under the Studio composer. The permission mode lives here instead of the
 * toolbar, and only once a runnable route is selected; bot and shared Chats pass no
 * provider state, so they show no route permission.
 */
export function WebStudioContextRow({ providerState, projectControl, computerLabel, computerControl, permissionModeRequest }: {
  providerState?: ReturnType<typeof useChatProviderState>;
  projectControl?: ReactNode;
  computerLabel?: string;
  /** The Run on trigger (Figma 93.5), in place of the computer label. */
  computerControl?: ReactNode;
  permissionModeRequest: number;
}) {
  const runnable = providerState?.selectionAvailable ? providerState : undefined;
  const selected = runnable?.selected ?? null;
  const permissionControl = runnable && selected && selected.permissionModes.length > 1 ? (
    <ChatComposerSelect openRequest={permissionModeRequest} label="Permission mode" value={selected.permissionMode}
      options={selected.permissionModes.map((mode) => ({ value: mode, label: studioPermissionModeLabel(mode) }))}
      menuSide="top" menuZIndex={SHELL_Z_INDEX.popover} onChange={runnable.selectPermissionMode} />
  ) : undefined;
  return (
    <ComposerContextRow projectControl={projectControl} computerLabel={computerLabel} computerControl={computerControl}
      {...(selected ? { permissionLabel: studioPermissionModeLabel(selected.permissionMode) } : {})}
      permissionControl={permissionControl} />
  );
}
