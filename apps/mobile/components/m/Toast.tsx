import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

export type MToastTone = "neutral" | "success" | "error";

export interface MToastProps {
  message: string;
  tone?: MToastTone;
  undoLabel?: string;
  onUndo?: () => void;
  testID?: string;
}

/** M/Toast `3211:560`: overlays above the tab bar (no layout shift), with Undo. */
export function MToast({ message, tone = "neutral", undoLabel = "Undo", onUndo, testID }: MToastProps) {
  const insets = useSafeAreaInsets();
  return (
    <View pointerEvents="box-none" style={[styles.wrap, { bottom: insets.bottom + 64 }]}>
      <View testID={testID} accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.toast, tone === "error" && styles.error]}>
        <Text style={styles.message} numberOfLines={2}>{message}</Text>
        {onUndo ? (
          <PressableScale accessibilityRole="button" accessibilityLabel={undoLabel} onPress={onUndo} style={styles.undo}>
            <Text style={styles.undoLabel}>{undoLabel}</Text>
          </PressableScale>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { position: "absolute", left: mTokens.margin, right: mTokens.margin, alignItems: "center" },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[12],
    alignSelf: "stretch",
    paddingLeft: theme.v2.space[16],
    paddingRight: theme.v2.space[4],
    borderRadius: theme.v2.radius.card,
    backgroundColor: theme.v2.colors.controlPrimary,
  },
  error: { backgroundColor: theme.v2.colors.danger },
  message: { ...theme.v2.text.label, flex: 1, color: theme.v2.colors.onControlPrimary, paddingVertical: theme.v2.space[12] },
  undo: { minHeight: mTokens.touch, minWidth: mTokens.touch, justifyContent: "center", paddingHorizontal: theme.v2.space[12] },
  undoLabel: { ...theme.v2.text.labelMedium, color: theme.v2.colors.highlight },
}));
