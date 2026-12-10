import { childrenSheetView, type AgentNode } from "@matrix-os/contracts/mobile";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { Button, PressableScale, Sheet } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

/** M3.9 Children (`3218:191290`): every child with its status and last line. Finished ones stay listed until the parent ends. */
export function ChildrenSheet({ visible, childNodes, now, onClose, onOpen, onMessageAll }: {
  visible: boolean;
  childNodes: readonly AgentNode[];
  now: number;
  onClose: () => void;
  onOpen: (child: AgentNode) => void;
  /** Opens Steer on Send to all. Left out while no child is running. */
  onMessageAll?: () => void;
}) {
  const view = childrenSheetView(childNodes, now);
  return (
    <Sheet visible={visible} onClose={onClose} testID="children-sheet">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>{view.title}</Text>
        <Text style={styles.note}>{view.subtitle}</Text>
        <View style={styles.list}>
          {view.rows.map((row) => {
            const child = childNodes.find((candidate) => candidate.id === row.id)!;
            return (
              <PressableScale
                key={row.id}
                accessibilityRole="button"
                accessibilityLabel={`${row.title}, ${row.trailing}`}
                disabled={!child.sessionRef}
                onPress={() => onOpen(child)}
                style={styles.row}
              >
                <View style={styles.copy}>
                  <Text numberOfLines={1} style={styles.rowTitle}>{row.title}</Text>
                  {row.detail ? <Text numberOfLines={1} style={styles.note}>{row.detail}</Text> : null}
                </View>
                <Text style={[styles.trailing, row.status === "needs_you" && styles.needsYou]}>{row.trailing}</Text>
              </PressableScale>
            );
          })}
        </View>
        {onMessageAll ? <Button testID="children-message-all" label="Message all" variant="outline" fullWidth onPress={onMessageAll} /> : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: mTokens.margin, gap: theme.v2.space[8] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  note: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  list: { paddingVertical: theme.v2.space[4] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[8], minHeight: mTokens.touch, paddingVertical: theme.v2.space[6] },
  copy: { flex: 1, minWidth: 0 },
  rowTitle: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  trailing: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  needsYou: { color: theme.v2.colors.action },
}));
