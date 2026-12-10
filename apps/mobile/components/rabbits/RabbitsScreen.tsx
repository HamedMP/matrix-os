import { useRouter } from "expo-router";
import { FlatList, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { rabbitCardSpend, rabbitGallerySummary, type RabbitRow } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { MNavBar } from "@/components/m/NavBar";
import { AgentMascot, PressableScale } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import type { RabbitsState } from "@/lib/rabbits/use-rabbits";

export function rabbitHref(row: Pick<RabbitRow, "computerId" | "id">): string {
  return `/rabbit/${encodeURIComponent(row.computerId)}/${encodeURIComponent(row.id)}`;
}

/** M6.1 Rabbit card (`3224:6941`): avatar, spend today, name, role · computer, status pill. */
function RabbitCard({ row, onPress }: { row: RabbitRow; onPress: () => void }) {
  const { theme } = useUnistyles();
  const tone = {
    working: theme.v2.colors.info, needs_you: theme.v2.colors.action, error: theme.v2.colors.danger, hatching: theme.v2.colors.info,
    paused: theme.v2.colors.textSubtle, offline: theme.v2.colors.textSubtle, asleep: theme.v2.colors.info, idle: theme.v2.colors.textSubtle,
  }[row.state];
  const spend = rabbitCardSpend(row);
  return (
    <PressableScale
      testID={`rabbit-row-${row.computerId}/${row.id}`}
      accessibilityRole="button"
      accessibilityLabel={`${row.name}, ${row.career}, ${row.stateWord}, ${row.where}, ${row.today}`}
      onPress={onPress}
      style={[styles.card, row.state === "needs_you" && { borderColor: theme.v2.colors.action }]}
    >
      <View style={styles.cardTop}>
        <AgentMascot id={row.id} name={row.name} size={56} />
        {spend ? <Text style={styles.spend}>{spend}</Text> : null}
      </View>
      <Text numberOfLines={1} style={styles.name}>{row.name}</Text>
      <Text numberOfLines={2} style={styles.detail}>{`${row.career} · ${row.where}`}</Text>
      <View style={[styles.pill, { borderColor: tone }]}>
        <Text style={[styles.pillText, { color: tone }]}>{row.stateWord}</Text>
      </View>
    </PressableScale>
  );
}

/** M6.1 Rabbits gallery (`3224:6901`) and M6.6 empty (`3224:7594`). */
export function RabbitsScreen({ data }: { data: RabbitsState }) {
  const router = useRouter();
  const silent = [...data.unreachable, ...data.unsupported];
  const header = (
    <View>
      <MNavBar title="Rabbits" subtitle={data.loading ? undefined : rabbitGallerySummary(data.rows)} />
      {data.unsupported.length > 0 ? (
        <View style={styles.inset}><MBanner testID="rabbits-unsupported" tone="info" message={`Update Matrix on ${data.unsupported.join(", ")} to see its rabbits here.`} /></View>
      ) : null}
      {data.unreachable.length > 0 ? (
        <View style={styles.inset}><MBanner testID="rabbits-unreachable" tone="error" message={`Can't reach ${data.unreachable.join(", ")}.`} actionLabel="Retry" onAction={() => void data.refresh()} /></View>
      ) : null}
      {data.rows.length > 0 ? <Text accessibilityRole="header" style={styles.section}>{`Your rabbits · ${data.rows.length}`}</Text> : null}
    </View>
  );
  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={data.rows}
      numColumns={2}
      columnWrapperStyle={styles.columns}
      keyExtractor={(row) => `${row.computerId}/${row.id}`}
      ListHeaderComponent={header}
      renderItem={({ item }) => <RabbitCard row={item} onPress={() => router.push(rabbitHref(item) as never)} />}
      ListEmptyComponent={data.loading ? undefined : silent.length > 0 ? undefined : (
        // Native has no hatch flow yet (M6.7–M6.10 planned): the copy says where to hatch instead of a dead button.
        <MEmptyState testID="rabbits-empty" title="Hatch your first rabbit" description="Hatch an agent that works in the background. Start one in Studio on your computer and it shows up here." />
      )}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  content: { paddingBottom: theme.v2.space[24] },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  section: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textSubtle, paddingHorizontal: mTokens.margin, paddingTop: theme.v2.space[12], paddingBottom: theme.v2.space[8] },
  columns: { gap: theme.v2.space[16], paddingHorizontal: mTokens.margin, marginBottom: theme.v2.space[16] },
  card: {
    flex: 1,
    gap: theme.v2.space[4],
    padding: theme.v2.space[12],
    borderRadius: theme.v2.radius.card,
    borderWidth: 1,
    borderColor: theme.v2.colors.borderSubtle,
    backgroundColor: theme.v2.colors.background,
  },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  spend: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  name: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  pill: { alignSelf: "flex-start", borderWidth: 1, borderRadius: theme.v2.radius.full, paddingHorizontal: theme.v2.space[8], paddingVertical: 2 },
  pillText: { ...theme.v2.text.footnoteMedium },
}));
