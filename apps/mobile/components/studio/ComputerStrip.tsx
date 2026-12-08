import { FlatList } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MComputerCard } from "@/components/m/ComputerCard";
import type { ConnectionView } from "@/lib/studio/connection-grace";
import { mTokens } from "@/lib/m-tokens";
import {
  computerCardCaption,
  computerCardStatus,
  summaryAgeLabel,
  type StudioComputer,
  type StudioTotals,
  type SummaryState,
} from "@/lib/studio/model";
import { ALL_COMPUTERS, type StudioSelection } from "@/lib/studio/selection";

export interface ComputerStripProps {
  computers: readonly StudioComputer[];
  states: Readonly<Record<string, SummaryState>>;
  connection?: Readonly<Record<string, ConnectionView>>;
  totals: StudioTotals;
  selection: StudioSelection;
  onSelect: (selection: StudioSelection) => void;
  now: number;
}

function allCaption(totals: StudioTotals): string {
  if (totals.known === 0) return totals.unknown > 0 ? "Checking…" : "No computers";
  return totals.running > 0 ? `${totals.running} running` : "Nothing running";
}

/** "All computers" first, then each computer in the desktop sidebar order (MB-S1, M2.1/M2.3). */
export function ComputerStrip({ computers, states, connection, totals, selection, onSelect, now }: ComputerStripProps) {
  type Card = { id: string; computer: StudioComputer | null };
  const cards: Card[] = [{ id: ALL_COMPUTERS, computer: null }, ...computers.map((computer) => ({ id: computer.id, computer }))];
  return (
    <FlatList
      horizontal
      data={cards}
      keyExtractor={(card) => card.id}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.strip}
      testID="computer-strip"
      renderItem={({ item }) => {
        const computer = item.computer;
        if (!computer) {
          return (
            <MComputerCard
              testID="computer-card-all"
              title="All computers"
              caption={allCaption(totals)}
              status={totals.needsYou > 0 || totals.running > 0 ? "working" : "online"}
              kind="all"
              selected={selection === ALL_COMPUTERS}
              onPress={() => onSelect(ALL_COMPUTERS)}
            />
          );
        }
        const view = connection?.[computer.id] ?? "connected";
        const raw = states[computer.id] ?? { kind: "loading" as const };
        const state = raw.kind === "error" && view === "connected" ? { kind: "loading" as const } : raw;
        const status = computerCardStatus(computer, state, view);
        return (
          <MComputerCard
            testID={`computer-card-${computer.id}`}
            title={computer.label}
            caption={computerCardCaption(status, state)}
            status={status}
            kind={computer.kind}
            selected={selection === computer.id}
            staleLabel={state.kind === "ok" ? summaryAgeLabel(state.summary.asOf, now) : null}
            onPress={() => onSelect(computer.id)}
          />
        );
      }}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  strip: {
    gap: theme.v2.space[8],
    paddingHorizontal: mTokens.margin,
    paddingVertical: theme.v2.space[8],
  },
}));
