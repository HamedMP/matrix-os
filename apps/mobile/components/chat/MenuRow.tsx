import { Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { ChevronRightIcon, Icon, type IconData } from "@/components/ui";
import { DISABLED_OPACITY, PRESSED_OPACITY } from "@/components/ui/pressable-state";

const ROW_ICON_SIZE = 20;
const CHEVRON_SIZE = 18;

export interface MenuRowProps {
  icon: IconData;
  label: string;
  detail?: string;
  detailLines?: number;
  disabled?: boolean;
  /** The row removes something. */
  destructive?: boolean;
  /** The row leads to another page of the sheet. */
  opensPage?: boolean;
  onPress: () => void;
}

/** One choice in a sheet opened from the chat. */
export function MenuRow({
  icon, label, detail, detailLines = 1, disabled = false, destructive = false, opensPage = false, onPress,
}: MenuRowProps) {
  const { theme } = useUnistyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.row, disabled && styles.disabled, pressed && styles.pressed]}
    >
      <Icon icon={icon} size={ROW_ICON_SIZE} color={destructive ? theme.v2.colors.danger : undefined} />
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={[styles.label, destructive && styles.destructive]}>{label}</Text>
        {detail ? <Text numberOfLines={detailLines} style={styles.detail}>{detail}</Text> : null}
      </View>
      {opensPage ? <Icon icon={ChevronRightIcon} size={CHEVRON_SIZE} color={theme.v2.colors.textSubtle} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    minHeight: theme.v2.size.tapTarget,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[12],
    paddingHorizontal: theme.v2.space[16],
    paddingVertical: theme.v2.space[12],
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  label: {
    ...theme.v2.text.body,
    color: theme.v2.colors.textDefault,
  },
  destructive: {
    color: theme.v2.colors.danger,
  },
  detail: {
    ...theme.v2.text.footnote,
    color: theme.v2.colors.textSubtle,
  },
  disabled: {
    opacity: DISABLED_OPACITY,
  },
  pressed: {
    opacity: PRESSED_OPACITY,
  },
}));
