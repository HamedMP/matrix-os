import { useAuth } from "@clerk/clerk-expo";
import { useEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { MNavBar } from "@/components/m/NavBar";
import { ComputerStrip } from "@/components/studio/ComputerStrip";
import { ItemRowSkeletons } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import { studioSubtitle } from "@/lib/studio/model";
import { useStudioSelection } from "@/lib/studio/selection";
import type { StudioComputersState } from "@/lib/studio/use-studio-computers";

/** Ticks once a minute so "as of" labels age without new data. */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Skeletons only after 150 ms, never a flash (MB-F3). */
function useDelayedFlag(on: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [on, delayMs]);
  return on && shown;
}

export interface StudioScreenProps {
  data: StudioComputersState;
}

/** M2 Studio (`3215:294`): the computer strip and, per computer, its state. */
export function StudioScreen({ data }: StudioScreenProps) {
  const { userId } = useAuth();
  const [selection, select] = useStudioSelection(userId);
  const now = useMinuteClock();
  const showSkeleton = useDelayedFlag(data.loading, mTokens.skeletonDelayMs);
  const visible = selection === "all" ? data.computers : data.computers.filter((computer) => computer.id === selection);

  return (
    <View style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <MNavBar title="Studio" subtitle={data.loading ? undefined : studioSubtitle(data.totals)} />
        {data.failed ? (
          <View style={styles.inset}>
            <MBanner
              testID="studio-error"
              tone="error"
              message="Couldn't load your computers."
              actionLabel="Retry"
              onAction={() => void data.refresh()}
            />
          </View>
        ) : null}
        {data.loading ? (
          showSkeleton ? <View testID="studio-skeleton"><ItemRowSkeletons count={3} leadingSize={20} leadingShape="round" /></View> : null
        ) : data.computers.length === 0 && !data.failed ? (
          <MEmptyState
            testID="studio-empty"
            title="Add a computer"
            description="Pair a Mac or start your free Matrix computer to run agents here."
          />
        ) : (
          <ComputerStrip
            computers={data.computers}
            states={data.states}
            totals={data.totals}
            selection={visible.length > 0 ? selection : "all"}
            onSelect={select}
            now={now}
          />
        )}
        {visible.map((computer) => (data.states[computer.id]?.kind === "error" ? (
          <View key={computer.id} style={styles.inset}>
            <MBanner
              testID={`studio-computer-error-${computer.id}`}
              tone="error"
              message={`Can't reach ${computer.label}.`}
              actionLabel="Retry"
              onAction={() => void data.refresh()}
            />
          </View>
        ) : null))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.colors.background,
  },
  content: {
    paddingBottom: theme.v2.space[24],
  },
  inset: {
    paddingHorizontal: mTokens.margin,
    paddingVertical: theme.v2.space[4],
  },
}));
