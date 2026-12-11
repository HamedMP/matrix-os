import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

export type MBannerTone = "reconnecting" | "offline" | "info" | "error";

export interface MBannerProps {
  tone: MBannerTone;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}

/** M/Banner `3211:595`: Reconnecting/Offline/Info/Error. Sits on the failing part only (MB-F3). */
export function MBanner({ tone, message, actionLabel, onAction, testID }: MBannerProps) {
  return (
    <View testID={testID} accessibilityRole="alert" style={[styles.banner, styles[tone]]}>
      <Text style={styles.message}>{message}</Text>
      {actionLabel && onAction ? (
        <PressableScale accessibilityRole="button" accessibilityLabel={actionLabel} onPress={onAction} style={styles.action}>
          <Text style={styles.actionLabel}>{actionLabel}</Text>
        </PressableScale>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  banner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.v2.space[8],
    paddingHorizontal: theme.v2.space[12],
    paddingVertical: theme.v2.space[8],
    borderRadius: theme.v2.radius.control,
  },
  reconnecting: { backgroundColor: theme.v2.colors.highlight },
  offline: { backgroundColor: theme.v2.colors.controlSecondary },
  info: { backgroundColor: theme.v2.colors.accentSurface },
  error: { backgroundColor: theme.v2.colors.controlSecondary, borderWidth: theme.v2.borderWidth.hairline, borderColor: theme.v2.colors.danger },
  message: {
    ...theme.v2.text.label,
    flex: 1,
    color: theme.v2.colors.textDefault,
  },
  action: {
    minHeight: mTokens.touch,
    justifyContent: "center",
    paddingHorizontal: theme.v2.space[8],
  },
  actionLabel: {
    ...theme.v2.text.labelMedium,
    color: theme.v2.colors.textDefault,
  },
}));
