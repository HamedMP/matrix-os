import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { pickWinnerView, type MobileRace } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button } from "@/components/ui";

/**
 * M4.7 Race result · pick a winner (`3220:192029`) and M4.8 no finished run yet
 * (`3220:192159`) on Native. Only a finished run whose tests all passed can win;
 * the losers' worktrees are cleaned up by the computer after its Undo window.
 * Diffs, hunk merge and benchmarks stay on the desktop.
 */
export function RaceScreen({ race, error, onPick }: {
  race: MobileRace | undefined;
  error: unknown;
  onPick: (entryId: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const view = race ? pickWinnerView(race) : null;

  const pick = async (entryId: string) => {
    setBusy(entryId);
    setFailure(null);
    try {
      await onPick(entryId);
    } catch (cause: unknown) {
      console.warn("[mobile] race pick failed", cause instanceof Error ? cause.name : typeof cause);
      setFailure("Couldn't pick it. The race may have changed; look again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <StudioSettingsScreen backLabel="Inbox" title={view?.title ?? "Pick a winner"} subtitle={view?.subtitle}>
      {error ? <MBanner tone="error" message="Couldn't load this race." /> : null}
      {view ? (
        <View style={styles.body}>
          <Text style={styles.summary}>{view.summary}</Text>
          {view.winner ? <MBanner testID="race-winner" tone="info" message={view.winner} /> : null}
          {failure ? <MBanner tone="error" message={failure} /> : null}
          {view.rows.map((row, index) => (
            <View key={row.id} testID={`race-entry-${row.id}`} style={[styles.card, index === 0 && row.pickable && styles.cardLead]}>
              <View style={styles.head}>
                <Text numberOfLines={1} style={styles.label}>{row.label}</Text>
                <Text style={[styles.tag, row.tag === "Tests pass" ? styles.tagPass : row.tag.endsWith("failing") ? styles.tagFail : null]}>{row.tag}</Text>
              </View>
              <View style={styles.head}>
                <Text style={styles.detail}>{row.detail}</Text>
                <Text style={styles.detail}>{row.meta}</Text>
              </View>
              {row.pickable ? (
                <Button
                  label={row.pickLabel}
                  variant={index === 0 ? "filled" : "secondary"}
                  loading={busy === row.id}
                  disabled={busy !== null}
                  onPress={() => void pick(row.id)}
                />
              ) : null}
            </View>
          ))}
          {view.waiting ? <Button label={view.waiting} variant="secondary" fullWidth disabled onPress={() => undefined} /> : null}
        </View>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.v2.space[10] },
  summary: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  card: {
    gap: theme.v2.space[6],
    padding: theme.v2.space[12],
    borderRadius: theme.v2.radius.field,
    borderWidth: theme.v2.borderWidth.hairline,
    borderColor: theme.v2.colors.borderSubtle,
  },
  cardLead: { borderColor: theme.v2.colors.textDefault },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: theme.v2.space[8] },
  label: { ...theme.v2.text.labelMedium, flex: 1, color: theme.v2.colors.textDefault },
  tag: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  tagPass: { color: theme.v2.colors.success },
  tagFail: { color: theme.v2.colors.danger },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
}));
