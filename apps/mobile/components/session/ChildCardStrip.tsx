import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { childStrip, finishedChip, type AgentNode } from "@matrix-os/contracts/mobile";

import { MChildCard } from "@/components/m/ChildCard";
import { mTokens } from "@/lib/m-tokens";

/** M3.9 children (`3218:191290`): live cards, "+N", finished folded into one chip. */
export function ChildCardStrip({ nodes, onOpen }: { nodes: readonly AgentNode[]; onOpen: (child: AgentNode) => void }) {
  if (nodes.length === 0) return null;
  const strip = childStrip(nodes);
  const chip = finishedChip(strip.finished);
  return (
    <View testID="child-card-strip" style={styles.wrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {strip.cards.map((child) => <MChildCard key={child.id} child={child} onPress={() => onOpen(child)} />)}
        {strip.more > 0 ? <Text style={styles.more}>{`+${strip.more}`}</Text> : null}
      </ScrollView>
      {chip ? <Text testID="child-finished-chip" style={styles.chip}>{chip}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { gap: theme.v2.space[4], paddingVertical: theme.v2.space[4] },
  row: { gap: theme.v2.space[8], paddingHorizontal: mTokens.margin, alignItems: "center" },
  more: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textSubtle },
  chip: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle, paddingHorizontal: mTokens.margin },
}));
