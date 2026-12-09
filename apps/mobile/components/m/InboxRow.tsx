import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Button, PressableScale } from "@/components/ui";
import { AnalyticsMask } from "@/lib/analytics";
import { mTokens } from "@/lib/m-tokens";

// The mask is a View that also hides its contents from session replay; typed as one so it takes a style.
const MaskedView = AnalyticsMask as unknown as typeof View;

export interface MInboxRowProps {
  title: string;
  /** Source, harness and computer: "ux-pass · codex · Main computer". */
  detail: string;
  age: string;
  state: "needs_you" | "failed" | "stalled" | "done";
  /** Null: informational (a mission-control Maybe, or an action that lives elsewhere). */
  actionLabel: string | null;
  /** The avatar letter; defaults to the detail line's first letter. */
  initial?: string;
  /** Shown instead of the action once decided (M4.5, M4.9). */
  outcome?: string | null;
  actionDisabled?: boolean;
  onAction: () => void;
  onPress: () => void;
  testID?: string;
}

/** M/Inbox row `3212:226785`: Approval / Permission / Question / Race / Failed. */
export function MInboxRow({ title, detail, age, state, actionLabel, initial, outcome, actionDisabled, onAction, onPress, testID }: MInboxRowProps) {
  const { theme } = useUnistyles();
  const dot = state === "done" ? theme.v2.colors.success : state === "needs_you" ? theme.v2.colors.action : theme.v2.colors.danger;
  const word = state === "needs_you" ? "Needs you" : state === "done" ? "Done" : state === "stalled" ? "Stalled" : "Failed";
  return (
    <PressableScale testID={testID} accessibilityRole="button" accessibilityLabel={`${title}, ${word}, ${detail}, ${age}`} onPress={onPress} style={styles.row}>
      <View style={styles.avatar}>
        <Text style={styles.initial}>{(initial ?? detail).slice(0, 1).toUpperCase()}</Text>
        <View style={[styles.dot, { backgroundColor: dot }]} />
      </View>
      {/* Item titles can hold commands, paths and URLs: never in session replay. */}
      <MaskedView style={styles.text} testID={testID ? `${testID}-private` : undefined}>
        <Text numberOfLines={2} style={styles.title}>{title}</Text>
        <Text numberOfLines={2} style={styles.detail}>{detail}</Text>
        <Text style={styles.age}>{age}</Text>
      </MaskedView>
      {outcome ? (
        <Text testID={testID ? `${testID}-outcome` : undefined} style={styles.outcome} numberOfLines={2}>{outcome}</Text>
      ) : state === "done" || !actionLabel ? null : (
        <Button testID={testID ? `${testID}-action` : undefined} label={actionLabel} disabled={actionDisabled} onPress={onAction} />
      )}
    </PressableScale>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], minHeight: mTokens.rowMinHeight, paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[12] },
  avatar: { width: 40, height: 40, borderRadius: theme.v2.radius.full, alignItems: "center", justifyContent: "center", backgroundColor: theme.v2.colors.controlSecondary },
  initial: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  dot: { position: "absolute", right: -1, bottom: -1, width: 12, height: 12, borderRadius: theme.v2.radius.full, borderWidth: 2, borderColor: theme.v2.colors.background },
  text: { flex: 1, minWidth: 0, gap: theme.v2.space[2] },
  title: { ...theme.v2.text.bodyMedium, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  age: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary },
  outcome: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textSubtle, maxWidth: 120, textAlign: "right" },
}));
