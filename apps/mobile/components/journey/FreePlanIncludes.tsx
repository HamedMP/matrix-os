import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Icon } from "@/components/ui/Icon";
import { CheckIcon } from "@/components/ui/icons";
import { FREE_PLAN_INCLUDES } from "@/lib/free-plan-includes";

/** 3.1: the free plan's checklist, on a card. */
export function FreePlanIncludes() {
  const { theme } = useUnistyles();

  return (
    <View testID="free-plan-includes" accessibilityRole="list" style={styles.card}>
      {FREE_PLAN_INCLUDES.map((line) => (
        <View key={line} style={styles.item}>
          <View style={styles.check}>
            <Icon icon={CheckIcon} size={16} color={theme.v2.colors.textDefault} />
          </View>
          <Text style={styles.text}>{line}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    alignSelf: "stretch",
    gap: theme.v2.space[12],
    padding: theme.v2.space[16],
    borderRadius: theme.v2.radius.card,
    backgroundColor: theme.v2.colors.card,
  },
  item: {
    flexDirection: "row",
    gap: theme.v2.space[12],
  },
  // As tall as a line of text, so the tick sits on the first line.
  check: {
    height: 20,
    justifyContent: "center",
  },
  text: {
    ...theme.v2.text.label,
    flex: 1,
    color: theme.v2.colors.textDefault,
  },
}));
