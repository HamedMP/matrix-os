import { OWN_COMPUTER_CHOICE } from "@matrix-os/contracts/mobile";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

/**
 * M1.5 "Where should agents run?" (`3221:5714`) on Native, shown while the
 * account has no computer. Own compute first: agents run free on the person's
 * own computer through matrix-node; Add a computer opens pairing (M19).
 */
export function OwnComputerChoice({ onAddComputer }: { onAddComputer: () => void }) {
  const view = OWN_COMPUTER_CHOICE;
  return (
    <View testID="studio-empty" style={styles.wrap}>
      <Text accessibilityRole="header" style={styles.title}>{view.title}</Text>
      <Text style={styles.subtitle}>{view.subtitle}</Text>
      <View style={styles.card}>
        <View style={styles.head}>
          <Text style={styles.cardTitle}>{view.option.title}</Text>
          <Text style={styles.badge}>{view.option.badge}</Text>
        </View>
        <Text style={styles.detail}>{view.option.detail}</Text>
        {view.option.points.map((point) => <Text key={point} style={styles.point}>{`✓ ${point}`}</Text>)}
      </View>
      <Text style={styles.detail}>{view.steps}</Text>
      <Button label={view.action} size="large" fullWidth onPress={onAddComputer} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { gap: theme.v2.space[12], paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[16] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  subtitle: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  card: {
    gap: theme.v2.space[6],
    padding: theme.v2.space[14],
    borderRadius: theme.v2.radius.field,
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.textDefault,
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.v2.space[8] },
  cardTitle: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  badge: { ...theme.v2.text.footnote, color: theme.v2.colors.success },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  point: { ...theme.v2.text.footnote, color: theme.v2.colors.textDefault },
}));
