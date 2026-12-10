import { ScrollView, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  needsYouAction,
  needsYouFilterChips,
  needsYouMeta,
  type MobileNeedsYouItem,
  type NeedsYouCategory,
} from "@matrix-os/contracts/mobile";

import { MInboxRow } from "@/components/m/InboxRow";
import { PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

export type NeedsYouFilter = "all" | NeedsYouCategory;

/** M17.1 kind filters: All N, then the kinds present. */
export function NeedsYouFilters({ categories, selected, onSelect }: { categories: readonly NeedsYouCategory[]; selected: NeedsYouFilter; onSelect: (filter: NeedsYouFilter) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="radiogroup" accessibilityLabel="Needs you filter" contentContainerStyle={styles.filters}>
      {needsYouFilterChips(categories).map((chip) => {
        const checked = chip.id === selected;
        return (
          <PressableScale
            key={chip.id}
            testID={`needs-you-filter-${chip.id}`}
            accessibilityRole="radio"
            accessibilityLabel={chip.label}
            accessibilityState={{ checked }}
            onPress={() => onSelect(chip.id)}
            style={[styles.chip, checked && styles.chipChecked]}
          >
            <Text style={[styles.chipLabel, checked && styles.chipLabelChecked]}>{chip.label}</Text>
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

/**
 * A mission-control row. Move… opens the Move sheet (M17.3) and Sign in opens Agents and providers; Nudge and Open join with the
 * agent page (M17.6), and a Maybe never acts.
 */
export function MissionRow({ item, onMove, onSignIn, onOpenPage }: { item: MobileNeedsYouItem; onMove: () => void; onSignIn: () => void; onOpenPage: (lineageId: string) => void }) {
  const label = needsYouAction(item);
  const lineageId = item.lineageId;
  // Nudge and Open act on the agent page, which needs the agent's lineage (asked of WS-4).
  const openPage = lineageId && (label === "Nudge" || label === "Open") ? () => onOpenPage(lineageId) : null;
  const action = label === "Move…" ? onMove : label === "Sign in" ? onSignIn : openPage;
  return (
    <MInboxRow
      testID={`mission-row-${item.id}`}
      title={item.title}
      detail={item.detail}
      age={needsYouMeta(item)}
      initial={item.agentLabel}
      state={item.kind === "stalled" || item.kind === "deadlock" ? "stalled" : "needs_you"}
      actionLabel={action ? label : null}
      onAction={action ?? (() => undefined)}
      onPress={action ?? (() => undefined)}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  filters: { gap: theme.v2.space[8], paddingHorizontal: mTokens.margin },
  chip: { minHeight: 36, justifyContent: "center", paddingHorizontal: theme.v2.space[14], borderRadius: theme.v2.radius.full, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
  chipChecked: { backgroundColor: theme.v2.colors.textDefault, borderColor: theme.v2.colors.textDefault },
  chipLabel: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  chipLabelChecked: { color: theme.v2.colors.background },
}));
