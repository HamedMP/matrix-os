import { useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { NEED_COPY } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { AgentMascot, Button, ConfirmDialog, Icon, PressableScale } from "@/components/ui";
import { BackIcon } from "@/components/ui/icons";
import { useMobileClient } from "@/lib/client";
import { mTokens } from "@/lib/m-tokens";
import { rabbitsQueryKey, useRabbits } from "@/lib/rabbits/use-rabbits";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** M6.3 rabbit profile (`3224:7113`): status, the blocking need (M6.5) and pause, resume, archive. */
export default function RabbitProfileRoute() {
  const params = useLocalSearchParams<{ computer?: string | string[]; id?: string | string[] }>();
  const computerId = first(params.computer) ?? "";
  const rabbitId = first(params.id) ?? "";
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const studio = useStudioComputers();
  const rabbits = useRabbits(studio.computers);
  const row = rabbits.rows.find((candidate) => candidate.computerId === computerId && candidate.id === rabbitId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const act = async (verb: "pause" | "resume" | "archive") => {
    if (!row) return;
    setBusy(true);
    setError(null);
    try {
      await client.computer(computerId).rabbits[verb](row.id, row.revision);
      await queryClient.invalidateQueries({ queryKey: rabbitsQueryKey(computerId) });
      if (verb === "archive") router.back();
    } catch (failure: unknown) {
      console.warn("[rabbits] action failed", failure instanceof Error ? failure.name : typeof failure);
      setError("Couldn't update this rabbit. Pull to refresh and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <PressableScale accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}>
        <Icon icon={BackIcon} size={22} />
      </PressableScale>
      {!row ? (
        rabbits.loading ? null : <MEmptyState testID="rabbit-gone" title="This rabbit isn't here" description="It may have been archived on another device." />
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.head}>
            <AgentMascot id={row.id} name={row.name} size={72} />
            <Text accessibilityRole="header" style={styles.name}>{row.name}</Text>
            <Text style={styles.detail}>{`${row.career} · ${row.where}`}</Text>
            <Text testID="rabbit-state" style={styles.detail}>{`${row.stateWord} · ${row.today}`}</Text>
          </View>
          {row.blockingNeed ? (
            <MBanner
              testID="rabbit-need"
              tone="reconnecting"
              message={NEED_COPY[row.blockingNeed].title}
              actionLabel={NEED_COPY[row.blockingNeed].fix}
              onAction={() => router.push("/inbox" as never)}
            />
          ) : null}
          {error ? <MBanner tone="error" message={error} /> : null}
          {row.state === "paused" ? (
            <Button testID="rabbit-resume" label="Resume" fullWidth loading={busy} onPress={() => void act("resume")} />
          ) : (
            <Button testID="rabbit-pause" label="Pause" variant="secondary" fullWidth loading={busy} onPress={() => void act("pause")} />
          )}
          <Button testID="rabbit-archive" label="Archive" variant="outline" fullWidth disabled={busy} onPress={() => setConfirmArchive(true)} />
        </ScrollView>
      )}
      <ConfirmDialog
        visible={confirmArchive}
        title="Archive this rabbit?"
        message="It stops working. You can bring it back from the desktop."
        confirmLabel="Archive"
        destructive
        dismissAccessibilityLabel="Keep the rabbit"
        onCancel={() => setConfirmArchive(false)}
        onConfirm={() => {
          setConfirmArchive(false);
          void act("archive");
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  back: { width: mTokens.touch, height: mTokens.touch, alignItems: "center", justifyContent: "center", marginLeft: theme.v2.space[8] },
  content: { padding: mTokens.margin, gap: theme.v2.space[12] },
  head: { alignItems: "center", gap: theme.v2.space[4] },
  name: { ...theme.v2.text.heading, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
}));
