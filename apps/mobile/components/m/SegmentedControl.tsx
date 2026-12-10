import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { PressableScale } from "@/components/ui";

export interface MSegmentedOption<T extends string> {
  id: T;
  label: string;
  testID?: string;
}

/** M/Segmented control `3210:191070`: one choice of a few, read as radio buttons. */
export function MSegmentedControl<T extends string>({ options, selected, onSelect, disabled = false, accessibilityLabel }: {
  options: readonly MSegmentedOption<T>[];
  selected: T | undefined;
  onSelect: (id: T) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel} style={styles.segments}>
      {options.map((option) => {
        const isSelected = selected === option.id;
        return (
          <PressableScale
            key={option.id}
            testID={option.testID}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: isSelected, disabled }}
            disabled={disabled}
            onPress={() => { if (!isSelected) onSelect(option.id); }}
            style={[styles.segment, isSelected && styles.segmentSelected]}
          >
            <Text style={[styles.label, isSelected && styles.labelSelected]}>{option.label}</Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  segments: {
    flexDirection: "row",
    padding: theme.v2.space[2],
    borderRadius: theme.v2.radius.control,
    backgroundColor: theme.v2.colors.card,
  },
  segment: {
    flex: 1,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.v2.radius.badge,
  },
  segmentSelected: { backgroundColor: theme.v2.colors.background },
  label: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  labelSelected: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
}));
