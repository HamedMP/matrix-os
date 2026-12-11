import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { computerIcon } from "@/components/m/computer-icon";
import { Icon, PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import type { ComputerStatus, StudioComputer } from "@/lib/studio/model";

const STATUS_WORD: Record<ComputerStatus, string> = {
  online: "Online",
  working: "Working",
  reconnecting: "Reconnecting",
  offline: "Offline",
  sleeping: "Asleep",
};

export interface MComputerCardProps {
  title: string;
  caption: string;
  status: ComputerStatus;
  kind: StudioComputer["kind"] | "all";
  selected: boolean;
  /** "as of 2m" when the status is older than 60 s. */
  staleLabel?: string | null;
  onPress: () => void;
  testID?: string;
}

/** M/Computer card `3211:258`: Online/Working/Reconnecting/Offline/Sleeping × Selected. */
export function MComputerCard({ title, caption, status, kind, selected, staleLabel, onPress, testID }: MComputerCardProps) {
  const { theme } = useUnistyles();
  const dotColor = {
    online: theme.v2.colors.success,
    working: theme.v2.colors.highlight,
    reconnecting: theme.v2.colors.highlight,
    offline: theme.v2.colors.textTertiary,
    sleeping: theme.v2.colors.info,
  }[status];
  const dimmed = status === "offline" || status === "sleeping";
  return (
    <PressableScale
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${title}, ${STATUS_WORD[status]}, ${caption}${staleLabel ? `, ${staleLabel}` : ""}`}
      onPress={onPress}
      style={[styles.card, selected && styles.cardSelected, dimmed && styles.cardDimmed]}
    >
      <View style={styles.top}>
        <Icon icon={computerIcon(kind)} size={20} />
        <View testID={testID ? `${testID}-dot` : undefined} style={[styles.dot, { backgroundColor: dotColor }]} />
      </View>
      <Text numberOfLines={1} style={styles.title}>{title}</Text>
      <Text numberOfLines={1} style={styles.caption}>
        {staleLabel ? `${caption} · ${staleLabel}` : caption}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    width: mTokens.cardWidth,
    minHeight: mTokens.cardHeight,
    padding: theme.v2.space[12],
    borderRadius: mTokens.cardRadius,
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
    backgroundColor: theme.v2.colors.background,
    gap: theme.v2.space[4],
  },
  cardSelected: {
    backgroundColor: theme.v2.colors.controlSecondary,
    borderColor: theme.v2.colors.borderSubtle,
  },
  cardDimmed: {
    opacity: 0.6,
  },
  top: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: theme.v2.space[4],
  },
  dot: {
    width: theme.v2.size.statusDot,
    height: theme.v2.size.statusDot,
    borderRadius: theme.v2.radius.full,
  },
  title: {
    ...theme.v2.text.bodySemiBold,
    color: theme.v2.colors.textDefault,
  },
  caption: {
    ...theme.v2.text.footnote,
    color: theme.v2.colors.textSubtle,
  },
}));
