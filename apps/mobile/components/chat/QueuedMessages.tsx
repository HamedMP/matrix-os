import { useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import {
  DeleteIcon, DocumentIcon, EditIcon, Icon, MoreIcon, MoveDownIcon, MoveUpIcon, Sheet, SheetGrabber, SteerIcon,
} from "@/components/ui";
import { PRESSED_OPACITY } from "@/components/ui/pressable-state";
import type { QueuedMessage } from "@/lib/chat-queue";
import type { ChatQueueWork, QueueAction } from "@/lib/chat-queue-state";

import { MenuRow } from "./MenuRow";

const MORE_ICON_SIZE = 18;
const ATTACHMENT_ICON_SIZE = 16;
// The share of the window's height the rows may take before they scroll, so
// that the conversation stays in view, above the keyboard too.
const LIST_HEIGHT_SHARE = 0.2;
const LIST_HEIGHT_SHARE_ON_KEYBOARD = 0.13;

const PROGRESS: Record<QueueAction, string> = { steer: "Adding", edit: "Saving", move: "Moving", delete: "Deleting" };

export interface QueuedMessagesProps {
  /** The person's messages waiting for their turn, next one first. */
  messages: readonly QueuedMessage[];
  /** The working run takes messages. */
  steerable: boolean;
  /** The change on its way. The rows wait for it. */
  change: ChatQueueWork["change"];
  /** Why the last change was not made. */
  notice: string | null;
  /** Nothing can be changed, as while one of them is being edited. */
  disabled: boolean;
  onSteer: (id: string) => void;
  onEdit: (id: string) => void;
  onMove: (id: string, direction: "up" | "down") => void;
  onDelete: (id: string) => void;
}

/** The messages that wait for their turn, above the composer. A tap on one opens what can be done with it. */
export function QueuedMessages({
  messages, steerable, change, notice, disabled, keyboardOpen, onSteer, onEdit, onMove, onDelete,
}: QueuedMessagesProps & { keyboardOpen: boolean }) {
  const { height } = useWindowDimensions();
  // The message stays drawn while the sheet slides away.
  const [sheet, setSheet] = useState<{ open: boolean; message: QueuedMessage | null }>({ open: false, message: null });
  const index = messages.findIndex((message) => message.id === sheet.message?.id);
  const opened = messages[index] ?? sheet.message;
  // A message that has left the queue takes its menu with it.
  if (sheet.open && index < 0) setSheet({ ...sheet, open: false });

  const choose = (action: (id: string) => void) => () => {
    if (!opened) return;
    setSheet({ open: false, message: opened });
    action(opened.id);
  };

  return (
    <>
      {messages.length > 0 ? (
        <View testID="queued-messages" style={styles.wrap}>
          <View style={styles.card}>
            <Text accessibilityRole="header" style={styles.title}>Queued</Text>
            {notice ? <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text> : null}
            <ScrollView
              testID="queued-messages-list"
              alwaysBounceVertical={false}
              keyboardShouldPersistTaps="handled"
              style={[styles.list, {
                maxHeight: Math.round(height * (keyboardOpen ? LIST_HEIGHT_SHARE_ON_KEYBOARD : LIST_HEIGHT_SHARE)),
              }]}
            >
              {messages.map((message, position) => (
                <QueuedRow
                  key={message.id}
                  message={message}
                  place={`${position + 1} of ${messages.length}`}
                  progress={change?.queuedTurnId === message.id ? PROGRESS[change.action] : null}
                  disabled={disabled || change !== null}
                  onPress={() => setSheet({ open: true, message })}
                />
              ))}
            </ScrollView>
          </View>
        </View>
      ) : null}
      <Sheet visible={sheet.open} onClose={() => setSheet((current) => ({ ...current, open: false }))} testID="queued-message-sheet">
        {opened ? (
          <QueuedMessageActions
            message={opened}
            onSteer={steerable && opened.steerable ? choose(onSteer) : undefined}
            onEdit={opened.editable ? choose(onEdit) : undefined}
            onMoveUp={index > 0 ? choose((id) => onMove(id, "up")) : undefined}
            onMoveDown={index >= 0 && index < messages.length - 1 ? choose((id) => onMove(id, "down")) : undefined}
            onDelete={choose(onDelete)}
          />
        ) : null}
      </Sheet>
    </>
  );
}

function QueuedRow({ message, place, progress, disabled, onPress }: {
  message: QueuedMessage;
  place: string;
  /** What is being done with it, while it is. */
  progress: string | null;
  disabled: boolean;
  onPress: () => void;
}) {
  const { theme } = useUnistyles();
  const { colors } = theme.v2;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Queued message ${place}, ${message.label}${message.hasAttachments ? ", has attachments" : ""}`}
      accessibilityHint="Opens what you can do with it"
      accessibilityState={{ busy: progress !== null, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {message.hasAttachments ? <Icon icon={DocumentIcon} size={ATTACHMENT_ICON_SIZE} color={colors.textSubtle} /> : null}
      <Text numberOfLines={1} style={styles.label}>{message.label}</Text>
      {progress
        ? <ActivityIndicator accessibilityLabel={progress} size="small" color={colors.textSubtle} />
        : <Icon icon={MoreIcon} size={MORE_ICON_SIZE} color={colors.textSubtle} />}
    </Pressable>
  );
}

/** What can be done with one waiting message. What cannot is left out. */
function QueuedMessageActions({ message, onSteer, onEdit, onMoveUp, onMoveDown, onDelete }: {
  message: QueuedMessage;
  onSteer?: () => void;
  onEdit?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onDelete: () => void;
}) {
  const { theme } = useUnistyles();
  const insets = useSafeAreaInsets();
  return (
    <View testID="queued-message-actions" style={[styles.menu, { paddingBottom: insets.bottom + theme.v2.space[10] }]}>
      <SheetGrabber />
      <Text accessibilityRole="header" numberOfLines={3} style={styles.menuTitle}>{message.label}</Text>
      <View style={styles.group}>
        {onSteer ? <MenuRow icon={SteerIcon} label="Steer now" detail="Add it to what the agent is doing" onPress={onSteer} /> : null}
        {onEdit ? <MenuRow icon={EditIcon} label="Edit" onPress={onEdit} /> : null}
        {onMoveUp ? <MenuRow icon={MoveUpIcon} label="Move up" onPress={onMoveUp} /> : null}
        {onMoveDown ? <MenuRow icon={MoveDownIcon} label="Move down" onPress={onMoveDown} /> : null}
        <MenuRow icon={DeleteIcon} label="Delete" destructive onPress={onDelete} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: {
    paddingHorizontal: theme.v2.space[12],
    paddingBottom: theme.v2.space[8],
  },
  card: {
    overflow: "hidden",
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderHairline,
    borderRadius: theme.v2.radius.composer,
    backgroundColor: theme.v2.colors.card,
  },
  title: {
    ...theme.v2.text.captionMedium,
    color: theme.v2.colors.textSubtle,
    paddingTop: theme.v2.space[10],
    paddingHorizontal: theme.v2.space[14],
  },
  notice: {
    ...theme.v2.text.footnote,
    color: theme.v2.colors.danger,
    paddingTop: theme.v2.space[4],
    paddingHorizontal: theme.v2.space[14],
  },
  list: {
    flexGrow: 0,
  },
  row: {
    minHeight: theme.v2.size.tapTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
    paddingHorizontal: theme.v2.space[14],
  },
  pressed: {
    opacity: PRESSED_OPACITY,
  },
  label: {
    ...theme.v2.text.label,
    flex: 1,
    color: theme.v2.colors.textDefault,
  },
  // The grabber brings the space above it.
  menu: {
    gap: theme.v2.space[14],
    paddingHorizontal: theme.v2.space[20],
  },
  menuTitle: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
  },
  group: {
    overflow: "hidden",
    borderRadius: theme.v2.radius.field,
    backgroundColor: theme.v2.colors.card,
  },
}));
