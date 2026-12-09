import { useRouter } from "expo-router";
import { FlatList, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { RabbitRow } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { MNavBar } from "@/components/m/NavBar";
import { AgentMascot, PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import type { RabbitsState } from "@/lib/rabbits/use-rabbits";

export function rabbitHref(row: Pick<RabbitRow, "computerId" | "id">): string {
  return `/rabbit/${encodeURIComponent(row.computerId)}/${encodeURIComponent(row.id)}`;
}

function RabbitRowView({ row, onPress }: { row: RabbitRow; onPress: () => void }) {
  const { theme } = useUnistyles();
  const ring = {
    working: theme.v2.colors.highlight, needs_you: theme.v2.colors.action, error: theme.v2.colors.danger, hatching: theme.v2.colors.info,
    paused: theme.v2.colors.textTertiary, offline: theme.v2.colors.textTertiary, asleep: theme.v2.colors.info, idle: theme.v2.colors.borderSubtle,
  }[row.state];
  return (
    <PressableScale testID={`rabbit-row-${row.computerId}/${row.id}`} accessibilityRole="button" accessibilityLabel={`${row.name}, ${row.career}, ${row.stateWord}, ${row.where}, ${row.today}`} onPress={onPress} style={styles.row}>
      <View style={[styles.ring, { borderColor: ring }]}>
        <AgentMascot id={row.id} name={row.name} size={40} />
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} style={styles.name}>{row.name}</Text>
        <Text numberOfLines={1} style={styles.detail}>{`${row.career} · ${row.where}`}</Text>
        <Text numberOfLines={1} style={styles.detail}>{row.today}</Text>
      </View>
      <Text style={[styles.state, row.state === "needs_you" && styles.stateNeedsYou]}>{row.stateWord}</Text>
    </PressableScale>
  );
}

/** M6.1 Rabbits gallery (`3224:6901`) and M6.6 empty (`3224:7594`). */
export function RabbitsScreen({ data }: { data: RabbitsState }) {
  const router = useRouter();
  const silent = [...data.unreachable, ...data.unsupported];
  const header = (
    <View>
      <MNavBar title="Rabbits" subtitle={data.loading ? undefined : `${data.rows.length} ${data.rows.length === 1 ? "rabbit" : "rabbits"}`} />
      {data.unsupported.length > 0 ? (
        <View style={styles.inset}><MBanner testID="rabbits-unsupported" tone="info" message={`Update Matrix on ${data.unsupported.join(", ")} to see its rabbits here.`} /></View>
      ) : null}
      {data.unreachable.length > 0 ? (
        <View style={styles.inset}><MBanner testID="rabbits-unreachable" tone="error" message={`Can't reach ${data.unreachable.join(", ")}.`} actionLabel="Retry" onAction={() => void data.refresh()} /></View>
      ) : null}
    </View>
  );
  return (
    <FlatList
      style={styles.screen}
      data={data.rows}
      keyExtractor={(row) => `${row.computerId}/${row.id}`}
      ListHeaderComponent={header}
      renderItem={({ item }) => <RabbitRowView row={item} onPress={() => router.push(rabbitHref(item) as never)} />}
      ListEmptyComponent={data.loading ? undefined : silent.length > 0 ? undefined : (
        <MEmptyState testID="rabbits-empty" title="No rabbits yet" description="A rabbit is an agent with a purpose that keeps working on its own. Hatch one from the desktop for now." />
      )}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], minHeight: 72, paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[8] },
  ring: { borderWidth: 2, borderRadius: theme.v2.radius.full, padding: 2 },
  text: { flex: 1, minWidth: 0 },
  name: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  state: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textSubtle },
  stateNeedsYou: { color: theme.v2.colors.action },
}));
