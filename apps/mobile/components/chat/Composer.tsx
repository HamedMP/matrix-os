import { useState, type ReactNode, type Ref } from "react";
import { Platform, Text, TextInput, View, type TextInputInstance } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button, IconButton, SendIcon, StopIcon } from "@/components/ui";
import type { ComposerAttachment } from "@/lib/chat-attachments";
import { isComposerSpeechBusy, type ComposerSpeech } from "@/lib/speech/composer-speech";

import { AttachmentTray } from "./AttachmentTray";
import { SpeechButton, SpeechToolbarStatus } from "./ComposerSpeechControls";
import { useInputRelayout } from "./use-input-relayout";

const TOOLBAR_ICON_SIZE = 18;
const STOP_ICON_SIZE = 16;
/** How many lines the input grows to before its text scrolls inside it. */
const MAX_INPUT_LINES = 6;

// What the empty input says while dictation holds it, in the web app's words.
const SPEECH_PLACEHOLDERS: Partial<Record<ComposerSpeech["phase"], string>> = {
  requesting_permission: "Waiting for microphone permission...",
  recording: "Recording — stop when you're done",
  transcribing: "Transcribing into an editable draft...",
};

export interface ComposerEditing {
  id: string;
  hasAttachments: boolean;
  canSave: boolean;
  saving: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}

export interface ComposerProps {
  inputRef?: Ref<TextInputInstance>;
  draft: string;
  onChangeDraft: (text: string) => void;
  placeholder: string;
  /** False while there is nobody to send as. */
  editable?: boolean;
  autoFocus?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
  canSend: boolean;
  /** Given what is in the input at the tap, which `draft` can be behind. */
  onSend: (text: string) => void;
  /** A turn is running: a stop button takes the send button's place, or stands beside it with `duringRun`. */
  running?: boolean;
  /** Stops the running turn. Left out while there is no run to stop yet. */
  onStop?: () => void;
  /** Sending goes on while a turn runs: `onSend` then sends for the turn after it. */
  duringRun?: {
    /** Adds the message to the running turn instead. Left out where the agent takes none. */
    onSteer?: (text: string) => void;
    canSteer: boolean;
  };
  /** The message is on its way: to wait for the next turn, or into the running one. */
  sending?: "queue" | "steer" | null;
  /** The input holds the words of a message already queued, in place of the draft. */
  editing?: ComposerEditing;
  /** The photos and files waiting to go with the message, in a row above the input. */
  attachments?: readonly ComposerAttachment[];
  onRemoveAttachment?: (id: string) => void;
  /** Why the message cannot be sent with what is waiting, said under the attachments. */
  attachmentNotice?: string | null;
  /** A previous send's result, independent of attachment preflight warnings. */
  sendError?: string | null;
  /** The "+" that adds to the message, at the start of the toolbar. */
  addControl?: ReactNode;
  /** The engine and model control, after the "+". */
  modelControl?: ReactNode;
  /** Dictation into the draft, with its microphone before send. Left out, there is no microphone. */
  speech?: ComposerSpeech;
  /** Whether the on-screen keyboard is showing, which the card then rests on. */
  keyboardOpen: boolean;
}

/** The message box pinned to the bottom of a chat: the input over a toolbar. */
export function Composer({
  inputRef,
  draft,
  onChangeDraft,
  placeholder,
  editable = true,
  autoFocus = false,
  onFocus,
  onBlur,
  canSend,
  onSend,
  running = false,
  onStop,
  duringRun,
  sending = null,
  editing,
  attachments,
  onRemoveAttachment,
  attachmentNotice,
  sendError,
  addControl,
  modelControl,
  speech,
  keyboardOpen,
}: ComposerProps) {
  const { theme } = useUnistyles();
  const { colors } = theme.v2;
  // While recording or transcribing, dictation stands in for the add and model controls.
  const speechStatus = speech?.phase === "recording" || speech?.phase === "transcribing" ? speech : null;
  // Grows to fit text the app puts in (dictation, a suggestion) as it does for typing.
  const { handleChangeText, typed, minHeightNudge } = useInputRelayout(draft, onChangeDraft);
  const [hasEdited, setHasEdited] = useState(false);
  if (editing && !hasEdited) setHasEdited(true);

  return (
    <View testID="composer" style={[styles.wrap, keyboardOpen && styles.wrapOnKeyboard]}>
      <View testID="composer-card" style={styles.card}>
        {editing ? (
          <Text style={styles.editingNote}>
            {editing.hasAttachments ? "Editing a queued message. Its attachments stay." : "Editing a queued message"}
          </Text>
        ) : null}
        {!editing && attachments && onRemoveAttachment ? (
          <AttachmentTray attachments={attachments} onRemove={onRemoveAttachment} />
        ) : null}
        {!editing && attachmentNotice ? (
          <Text testID="composer-attachment-notice" accessibilityRole="alert" style={styles.attachmentNotice}>
            {attachmentNotice}
          </Text>
        ) : null}
        {sendError ? (
          <Text testID="composer-send-error" accessibilityRole="alert" style={styles.speechError}>
            {sendError}
          </Text>
        ) : null}
        {speech?.error ? (
          <Text testID="composer-speech-error" accessibilityRole="alert" style={styles.speechError}>
            {speech.error}
          </Text>
        ) : null}
        {speech?.previewQuotaLabel ? (
          <Text testID="composer-speech-quota" accessibilityLiveRegion="polite" style={styles.speechQuota}>
            {speech.previewQuotaLabel}
          </Text>
        ) : null}
        {/* Return starts a new line; only the button sends. */}
        <TextInput
          // A queued message gets an input of its own, which takes the cursor. The draft takes it back from there:
          // Android would leave the keyboard open with nothing to type into.
          key={editing ? editing.id : "draft"}
          ref={inputRef}
          accessibilityLabel={editing ? "Queued message" : "Message Matrix"}
          multiline
          value={draft}
          onChangeText={handleChangeText}
          onFocus={onFocus}
          onBlur={onBlur}
          placeholder={(speech && SPEECH_PLACEHOLDERS[speech.phase]) ?? placeholder}
          placeholderTextColor={colors.textTertiary}
          // iOS colours the caret with the selection colour; Android has its own.
          selectionColor={Platform.OS === "ios" ? colors.success : undefined}
          cursorColor={colors.success}
          editable={editable}
          autoFocus={autoFocus || Boolean(editing) || (hasEdited && keyboardOpen)}
          style={styles.input(minHeightNudge)}
        />
        {running && duringRun && !editing && (canSend || sending) ? (
          <DuringRunRow {...duringRun} onSteer={duringRun.onSteer && (() => duringRun.onSteer?.(typed.current))}
            busy={sending === "steer"} waiting={isComposerSpeechBusy(speech)} />
        ) : null}
        <View testID="composer-toolbar" style={styles.toolbar}>
          <View testID="composer-toolbar-leading" style={styles.leading}>
            {speechStatus ? <SpeechToolbarStatus speech={speechStatus} /> : editing ? (
              <Button variant="outline" label="Cancel" disabled={editing.saving} onPress={editing.onCancel} />
            ) : (
              <>
                {addControl}
                {modelControl}
              </>
            )}
          </View>
          <View testID="composer-toolbar-trailing" style={styles.trailing}>
            {speech ? <SpeechButton speech={speech} disabled={!editable} /> : null}
            <PrimaryAction speech={speech} running={running} onStop={onStop} canSend={canSend}
              onSend={() => (editing ? editing.onSave : onSend)(typed.current)}
              sendsDuringRun={duringRun !== undefined} sending={sending === "queue"} editing={editing} />
          </View>
        </View>
      </View>
    </View>
  );
}

/** With something to send during a run: when Send would send it, and the way to send it into the run. */
function DuringRunRow({ onSteer, canSteer, busy, waiting }: {
  onSteer?: () => void;
  canSteer: boolean;
  busy: boolean;
  waiting: boolean;
}) {
  return (
    <View testID="composer-during-run" style={styles.duringRun}>
      <Text style={styles.duringRunNote}>Sends when the agent finishes</Text>
      {onSteer ? (
        <Button variant="outline" label="Steer now" loading={busy} disabled={!busy && (!canSteer || waiting)} onPress={onSteer} />
      ) : null}
    </View>
  );
}

/**
 * The end of the toolbar: it finishes a recording, stops a running turn, sends,
 * or saves the queued message being edited. The message waits while dictation
 * is filling it.
 */
function PrimaryAction({ speech, running, onStop, canSend, onSend, sendsDuringRun, sending, editing }: {
  speech: ComposerSpeech | undefined;
  running: boolean;
  onStop: (() => void) | undefined;
  canSend: boolean;
  /** Sends, or saves while a queued message is edited. */
  onSend: () => void;
  sendsDuringRun: boolean;
  sending: boolean;
  editing: ComposerEditing | undefined;
}) {
  const { theme } = useUnistyles();
  const { colors, radius, size } = theme.v2;
  const actionButton = {
    buttonSize: size.control,
    borderRadius: radius.full,
    backgroundColor: colors.textDefault,
    iconColor: colors.background,
  } as const;

  if (speech?.phase === "recording") {
    return (
      <IconButton
        {...actionButton}
        accessibilityLabel="Stop recording"
        icon={StopIcon}
        iconSize={STOP_ICON_SIZE}
        onPress={speech.stop}
      />
    );
  }
  const besideStop = sendsDuringRun || editing !== undefined;
  return (
    <>
      {running ? (
        <IconButton
          {...actionButton}
          {...(besideStop ? { backgroundColor: colors.card, iconColor: colors.textDefault } : null)}
          accessibilityLabel="Stop"
          icon={StopIcon}
          iconSize={STOP_ICON_SIZE}
          disabled={!onStop}
          onPress={onStop}
        />
      ) : null}
      {editing ? (
        <Button
          label="Save"
          loading={editing.saving}
          disabled={!editing.saving && (!editing.canSave || isComposerSpeechBusy(speech))}
          onPress={onSend}
        />
      ) : !running || sendsDuringRun ? (
        <IconButton
          {...actionButton}
          accessibilityLabel="Send message"
          icon={SendIcon}
          iconSize={TOOLBAR_ICON_SIZE}
          loading={sending}
          disabled={!canSend || isComposerSpeechBusy(speech)}
          onPress={onSend}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: {
    paddingHorizontal: theme.v2.space[12],
    paddingBottom: theme.v2.space[10],
  },
  wrapOnKeyboard: {
    paddingBottom: theme.v2.space[8],
  },
  card: {
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderHairline,
    borderRadius: theme.v2.radius.composer,
    backgroundColor: theme.v2.colors.background,
    boxShadow: theme.v2.designShadows.composer,
  },
  attachmentNotice: {
    ...theme.v2.text.footnote,
    color: theme.v2.colors.textSubtle,
    paddingTop: theme.v2.space[8],
    paddingHorizontal: theme.v2.space[14],
  },
  editingNote: {
    ...theme.v2.text.footnote,
    color: theme.v2.colors.textSubtle,
    paddingTop: theme.v2.space[10],
    paddingHorizontal: theme.v2.space[14],
  },
  duringRun: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
    paddingHorizontal: theme.v2.space[14],
    paddingBottom: theme.v2.space[8],
  },
  duringRunNote: {
    ...theme.v2.text.footnote,
    flex: 1,
    color: theme.v2.colors.textSubtle,
  },
  // The card's top and side padding, and the space above the toolbar, belong
  // to the input so that a tap anywhere in them focuses it. It is one line
  // high when empty and grows with the draft up to MAX_INPUT_LINES, after
  // which the text scrolls inside it.
  input: (minHeightNudge: number) => ({
    fontFamily: theme.v2.text.body.fontFamily,
    fontSize: theme.v2.text.body.fontSize,
    lineHeight: theme.v2.text.body.lineHeight,
    color: theme.v2.colors.textDefault,
    textAlignVertical: "top",
    paddingTop: theme.v2.space[14],
    paddingHorizontal: theme.v2.space[14],
    paddingBottom: theme.v2.space[10],
    minHeight: theme.v2.space[14] + theme.v2.text.body.lineHeight + theme.v2.space[10] + minHeightNudge,
    maxHeight: theme.v2.space[14] + MAX_INPUT_LINES * theme.v2.text.body.lineHeight + theme.v2.space[10],
  }),
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.v2.space[8],
    paddingHorizontal: theme.v2.space[14],
    paddingBottom: theme.v2.space[10],
  },
  leading: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
  },
  speechError: {
    ...theme.v2.text.footnote,
    color: theme.v2.colors.danger,
    paddingTop: theme.v2.space[8],
    paddingHorizontal: theme.v2.space[14],
  },
  speechQuota: {
    ...theme.v2.text.footnote,
    color: theme.v2.colors.textSubtle,
    paddingTop: theme.v2.space[8],
    paddingHorizontal: theme.v2.space[14],
  },
}));
