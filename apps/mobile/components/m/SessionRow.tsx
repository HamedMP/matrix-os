import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { BareTerminalIcon, ChatSessionIcon } from "@/components/m/icons";
import { Icon, PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import { sessionTrailing, type SessionStatus, type StudioSession } from "@/lib/studio/model";

const STATUS_WORD: Record<SessionStatus, string> = {
  working: "Working",
  needs_you: "Needs you",
  done: "Done",
  failed: "Failed",
  idle: "Idle",
  offline: "Offline",
};

export interface MSessionRowProps {
  session: StudioSession;
  /** Right column: "2m", "Needs you", "Done". Defaults to the M2.1 trailing column. */
  meta?: string;
  /** Clock for the default trailing time. */
  now?: number;
  /** Second line: project, computer, what it waits on. */
  detail?: string;
  pinned?: boolean;
  /** The computer is offline: the row keeps its last state, dimmed. */
  dimmed?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  onPressIn?: () => void;
  onAction?: (action: "pin" | "archive" | "rename") => void;
}

/** M/Session row `3211:399`: working / needs-you / done / failed / idle / offline. Status is icon plus word. */
export function MSessionRow({ session, meta, now, detail, pinned, dimmed, onPress, onLongPress, onPressIn, onAction }: MSessionRowProps) {
  const { theme } = useUnistyles();
  const tone = {
    working: theme.v2.colors.highlight,
    needs_you: theme.v2.colors.action,
    done: theme.v2.colors.success,
    failed: theme.v2.colors.danger,
    idle: theme.v2.colors.textTertiary,
    offline: theme.v2.colors.textTertiary,
  }[session.status];
  const title = session.agent ? `${session.name} · ${session.agent}` : session.name;
  const word = STATUS_WORD[session.status];
  return (
    <PressableScale
      testID={`session-row-${session.computerId}/${session.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${word}${detail ? `, ${detail}` : ""}${pinned ? ", pinned" : ""}`}
      accessibilityActions={onAction ? [
        { name: "pin", label: pinned ? "Unpin" : "Pin" },
        { name: "archive", label: "Archive" },
        { name: "rename", label: "Rename" },
      ] : undefined}
      onAccessibilityAction={onAction ? (event) => {
        const name = event.nativeEvent.actionName;
        if (name === "pin" || name === "archive" || name === "rename") onAction(name);
      } : undefined}
      onPress={onPress}
      onPressIn={onPressIn}
      onLongPress={onLongPress}
      style={[styles.row, dimmed && styles.dimmed]}
    >
      <View style={[styles.dot, { backgroundColor: tone }, session.status === "working" && styles.ring]} />
      <Icon icon={session.kind === "chat" ? ChatSessionIcon : BareTerminalIcon} size={20} color={theme.v2.colors.textSubtle} />
      <View style={styles.text}>
        <Text numberOfLines={2} style={styles.title}>{title}</Text>
        {detail ? <Text numberOfLines={1} style={styles.detail}>{detail}</Text> : null}
      </View>
      <Text
        numberOfLines={1}
        style={[styles.meta, session.status === "needs_you" && styles.metaNeedsYou, session.status === "failed" && { color: theme.v2.colors.danger }]}
      >
        {meta ?? (now === undefined ? word : sessionTrailing(session, now).text)}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[12],
    minHeight: mTokens.rowMinHeight,
    paddingHorizontal: mTokens.margin,
    paddingVertical: theme.v2.space[8],
    backgroundColor: theme.v2.colors.background,
  },
  dimmed: { opacity: 0.5 },
  dot: {
    width: theme.v2.size.statusDot,
    height: theme.v2.size.statusDot,
    borderRadius: theme.v2.radius.full,
  },
  ring: {
    width: theme.v2.size.statusDot + 4,
    height: theme.v2.size.statusDot + 4,
  },
  text: { flex: 1, minWidth: 0 },
  title: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  meta: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle, maxWidth: 96 },
  metaNeedsYou: { color: theme.v2.colors.action },
}));
