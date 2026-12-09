import { childBlockedLabel, type AgentNode } from "@matrix-os/contracts/mobile";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MApprovalCard } from "@/components/m/ApprovalCard";
import { useInboxContext } from "@/lib/inbox/inbox-context";
import { mTokens } from "@/lib/m-tokens";

/**
 * M3.10 Child blocked (`3218:191444`): a child's request inline in its parent.
 * It is the child's Inbox item, so answering here clears it everywhere once.
 * A question (no approval) shows its title and opens in the child.
 */
export function ChildBlockedCards({ blocked, parentName, now, onOpenChild }: {
  /** Children that need the person and name their Inbox item. */
  blocked: readonly AgentNode[];
  parentName: string;
  now: number;
  onOpenChild: (child: AgentNode) => void;
}) {
  const { inbox, decide, viewOf, isOffline } = useInboxContext();
  const items = blocked.flatMap((child) => {
    const item = inbox.merged.needsYou.find((candidate) => candidate.id === child.inboxItemId);
    return item ? [{ child, item }] : [];
  });
  if (items.length === 0) return null;
  return (
    <View testID="child-blocked" style={styles.wrap}>
      {items.map(({ child, item }) => {
        const label = childBlockedLabel(child, parentName);
        return item.approval ? (
          <MApprovalCard
            key={item.id}
            title={item.title}
            who={label}
            approval={item.approval}
            now={now}
            offline={isOffline(item.computerId)}
            busy={viewOf(item)?.phase === "sending"}
            onDecide={(option) => void decide(item, option)}
            onOpen={() => onOpenChild(child)}
          />
        ) : (
          <View key={item.id} style={styles.ask}>
            <Text style={styles.who}>{label}</Text>
            <Text style={styles.title} onPress={() => onOpenChild(child)} accessibilityRole="link">{item.title}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  wrap: { gap: theme.v2.space[8], paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  ask: { gap: theme.v2.space[4], padding: theme.v2.space[12], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card },
  who: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  title: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
}));
