import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

const KINDS = ["An agent asks to approve a change", "An agent has a question", "A run failed", "A run you started finished"] as const;

/** M1.12 push pre-prompt (`3222:6106`): a real example and the four kinds, before the system alert. */
export function PushPrePrompt({ onAllow, onNotNow }: { onAllow: () => void; onNotNow: () => void }) {
  return (
    <View style={styles.card} testID="push-preprompt" accessibilityRole="alert">
      <Text accessibilityRole="header" style={styles.title}>Get pinged when an agent needs you</Text>
      <Text style={styles.example}>ux-pass · codex on Main computer wants to edit 3 files</Text>
      {KINDS.map((kind) => <Text key={kind} style={styles.kind}>{`• ${kind}`}</Text>)}
      <View style={styles.actions}>
        <View style={styles.flex}><Button testID="push-preprompt-not-now" label="Not now" variant="text" fullWidth onPress={onNotNow} /></View>
        <View style={styles.flex}><Button testID="push-preprompt-allow" label="Allow notifications" fullWidth onPress={onAllow} /></View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { margin: mTokens.margin, padding: mTokens.margin, gap: theme.v2.space[8], borderRadius: mTokens.cardRadius, backgroundColor: theme.v2.colors.card },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  example: { ...theme.v2.text.callout, color: theme.v2.colors.textDefault },
  kind: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  actions: { flexDirection: "row", gap: theme.v2.space[8], marginTop: theme.v2.space[4] },
  flex: { flex: 1 },
}));
