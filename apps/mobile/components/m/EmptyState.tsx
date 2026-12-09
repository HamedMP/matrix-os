import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

export interface MEmptyStateProps {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}

/** M/Empty state `3212:226847`: one headline, one sentence, at most one action. Never a success message. */
export function MEmptyState({ title, description, actionLabel, onAction, testID }: MEmptyStateProps) {
  return (
    <View testID={testID} style={styles.wrap}>
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      <Text style={styles.description}>{description}</Text>
      {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: {
    alignItems: "center",
    gap: theme.v2.space[12],
    paddingHorizontal: mTokens.margin * 2,
    paddingVertical: theme.v2.space[24] * 2,
  },
  title: {
    ...theme.v2.text.headline,
    color: theme.v2.colors.textDefault,
    textAlign: "center",
  },
  description: {
    ...theme.v2.text.callout,
    color: theme.v2.colors.textSubtle,
    textAlign: "center",
  },
}));
