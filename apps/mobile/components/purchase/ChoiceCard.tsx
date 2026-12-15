import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

export interface ChoiceCardProps {
  title: string;
  /** Right of the title, such as the price. */
  trailing?: string;
  /** A line under the title, such as the machine. */
  detail?: string;
  /** A tag beside the title, such as "Current". */
  tag?: string;
  selected: boolean;
  onSelect: () => void;
  disabled?: boolean;
  /** What a screen reader says; defaults to the title, price and detail. */
  accessibilityLabel?: string;
  /** Content under the detail, such as the free plan's checklist. */
  children?: ReactNode;
  testID?: string;
}

/** One choice of a single-choice list (plans, regions, credit packs): a card with a radio. */
export function ChoiceCard({
  title,
  trailing,
  detail,
  tag,
  selected,
  onSelect,
  disabled = false,
  accessibilityLabel,
  children,
  testID,
}: ChoiceCardProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityLabel={accessibilityLabel ?? [title, trailing, detail].filter(Boolean).join(", ")}
      accessibilityState={{ checked: selected, disabled }}
      disabled={disabled}
      onPress={onSelect}
      style={({ pressed }) => [styles.card, selected && styles.selected, pressed && styles.pressed]}
    >
      <View style={styles.row}>
        <View style={[styles.radio, selected && styles.radioOn]} />
        <View style={styles.titleRow}>
          <Text style={styles.title} numberOfLines={1}>{title}</Text>
          {tag ? <Text style={styles.tag}>{tag}</Text> : null}
        </View>
        {trailing ? <Text style={styles.trailing}>{trailing}</Text> : null}
      </View>
      {detail ? <Text style={styles.detail}>{detail}</Text> : null}
      {children}
    </Pressable>
  );
}

const RADIO = 18;

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.v2.space[4],
    paddingVertical: theme.v2.space[12],
    paddingHorizontal: theme.v2.space[14],
    borderRadius: theme.v2.radius.card,
    borderWidth: 1,
    borderColor: theme.v2.colors.borderSubtle,
    backgroundColor: theme.v2.colors.background,
  },
  selected: {
    borderWidth: 1.5,
    borderColor: theme.v2.colors.textDefault,
  },
  pressed: {
    opacity: 0.7,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[10],
  },
  radio: {
    width: RADIO,
    height: RADIO,
    borderRadius: RADIO / 2,
    borderWidth: 1.5,
    borderColor: theme.v2.colors.textTertiary,
  },
  // A thick ring reads as the filled dot of the design.
  radioOn: {
    borderWidth: 5,
    borderColor: theme.v2.colors.textDefault,
  },
  titleRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.v2.space[8],
  },
  title: {
    ...theme.v2.text.bodySemiBold,
    flexShrink: 1,
    color: theme.v2.colors.textDefault,
  },
  tag: {
    ...theme.v2.text.micro,
    paddingHorizontal: theme.v2.space[6],
    paddingVertical: theme.v2.space[2],
    borderRadius: theme.v2.radius.tag,
    overflow: "hidden",
    color: theme.v2.colors.textSubtle,
    backgroundColor: theme.v2.colors.card,
  },
  trailing: {
    ...theme.v2.text.bodySemiBold,
    color: theme.v2.colors.textDefault,
  },
  detail: {
    ...theme.v2.text.caption,
    paddingLeft: RADIO + theme.v2.space[10],
    color: theme.v2.colors.textSubtle,
  },
}));
