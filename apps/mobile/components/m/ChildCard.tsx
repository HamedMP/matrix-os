import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { AgentNode } from "@matrix-os/contracts/mobile";

import { PressableScale } from "@/components/ui";

const WORD: Record<AgentNode["status"], string> = { working: "Working", needs_you: "Needs you", done: "Done", failed: "Failed", idle: "Idle" };

/** M/Child card `3212:226586`: status, where it runs and its last line. */
export function MChildCard({ child, onPress }: { child: AgentNode; onPress: () => void }) {
  const { theme } = useUnistyles();
  const dot = { working: theme.v2.colors.highlight, needs_you: theme.v2.colors.action, done: theme.v2.colors.success, failed: theme.v2.colors.danger, idle: theme.v2.colors.textTertiary }[child.status];
  return (
    <PressableScale testID={`child-card-${child.id}`} accessibilityRole="button" accessibilityLabel={`${child.name}, ${WORD[child.status]}, on ${child.where.label}`} onPress={onPress} style={styles.card}>
      <View style={styles.top}>
        <View style={[styles.dot, { backgroundColor: dot }]} />
        <Text numberOfLines={1} style={styles.name}>{child.name}</Text>
      </View>
      <Text numberOfLines={1} style={styles.meta}>{`${WORD[child.status]} · ${child.where.label}`}</Text>
      {child.lastLine ? <Text numberOfLines={1} style={styles.line}>{child.lastLine}</Text> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { width: 156, gap: theme.v2.space[2], padding: theme.v2.space[8], borderRadius: theme.v2.radius.card, backgroundColor: theme.v2.colors.card },
  top: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[6] },
  dot: { width: 8, height: 8, borderRadius: theme.v2.radius.full },
  name: { ...theme.v2.text.labelMedium, flex: 1, color: theme.v2.colors.textDefault },
  meta: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  line: { ...theme.v2.text.footnote, fontFamily: theme.v2.fonts.mono, color: theme.v2.colors.textTertiary },
}));
