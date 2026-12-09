import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { academyHomeView, type MobileAcademyHome } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button } from "@/components/ui";
import { FeatureUnsupportedError } from "@/lib/client";

/**
 * M18.1 Academy today (`3361:228918`) on Native: streak, today's lesson, the
 * week, picks from AI Insights and track progress. Starting a lesson runs it on
 * the home computer; the lesson screen (M18.2) is not built yet.
 */
export function AcademyHomeScreen({ home, error, computerLabel, onStart, onDismiss }: {
  home: MobileAcademyHome | undefined;
  error: unknown;
  computerLabel: string;
  onStart: (lessonId: string, project: string | null) => Promise<void>;
  onDismiss: (id: string) => Promise<void>;
}) {
  const view = home ? academyHomeView(home) : null;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const run = async (action: () => Promise<void>, done: string | null, failure: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
    } catch (cause: unknown) {
      console.warn("[mobile] academy action failed", cause instanceof Error ? cause.name : typeof cause);
      setNotice(failure);
    } finally {
      setBusy(false);
    }
  };

  return (
    <StudioSettingsScreen backLabel="More" title="Academy" subtitle={view?.subtitle}>
      {error ? <MBanner tone={error instanceof FeatureUnsupportedError ? "info" : "error"} message={error instanceof FeatureUnsupportedError ? `Update Matrix on ${computerLabel} to use Academy.` : "Couldn't load Academy."} /> : null}
      {view?.today && home?.today ? (
        <View style={styles.card}>
          <Text style={styles.label}>{view.today.label.toUpperCase()}</Text>
          <Text accessibilityRole="header" style={styles.title}>{view.today.title}</Text>
          <Text style={styles.muted}>{view.today.detail}</Text>
          <Button label="Start lesson" fullWidth disabled={busy} loading={busy} onPress={() => void run(() => onStart(view.today!.lessonId, home.today!.project), `Lesson started on ${computerLabel}.`, "Couldn't start the lesson. Try again.")} />
        </View>
      ) : null}
      {notice ? <Text accessibilityRole="alert" style={styles.muted}>{notice}</Text> : null}
      {view ? (
        <View accessibilityLabel="This week" style={styles.week}>
          {view.week.map((day, index) => (
            <View key={index} accessibilityLabel={`${day.day} ${day.state}`} style={styles.day}>
              <View style={[styles.dot, day.state === "done" && styles.dotDone, day.state === "today" && styles.dotToday]}>
                {day.state === "done" ? <Text style={styles.tick}>✓</Text> : null}
              </View>
              <Text style={styles.muted}>{day.day}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {view && view.picks.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Picked from your history</Text>
          {view.picks.map((pick) => (
            <View key={pick.id} style={styles.card}>
              <View style={styles.row}>
                <Text style={styles.label}>FROM AI INSIGHTS</Text>
                <Text style={styles.badge}>{pick.severity}</Text>
              </View>
              <Text style={styles.cardTitle}>{pick.title}</Text>
              <Text style={styles.muted}>{pick.detail}</Text>
              <View style={styles.row}>
                <Button label={pick.fix} variant="secondary" disabled={busy} onPress={() => void run(() => onStart(pick.lessonId, null), `Lesson started on ${computerLabel}.`, "Couldn't start the lesson. Try again.")} />
                <Button label="Dismiss" variant="text" onPress={() => void run(() => onDismiss(pick.id), null, "Couldn't dismiss that. Try again.")} />
              </View>
            </View>
          ))}
        </View>
      ) : null}
      {view && view.tracks.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Your tracks</Text>
          {view.tracks.map((track) => (
            <View key={track.id} style={styles.card}>
              <View style={styles.row}>
                <Text style={styles.cardTitle}>{track.title}</Text>
                <Text style={styles.muted}>{track.progress}</Text>
              </View>
              <View style={styles.track}><View style={[styles.fill, { width: `${track.pct}%` }]} /></View>
            </View>
          ))}
        </View>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: { gap: theme.v2.space[8], padding: theme.v2.space[14], borderRadius: theme.v2.radius.field, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
  label: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textSubtle },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  cardTitle: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
  muted: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  week: { flexDirection: "row", justifyContent: "space-between" },
  day: { alignItems: "center", gap: theme.v2.space[4] },
  dot: { width: 36, height: 36, borderRadius: theme.v2.radius.full, alignItems: "center", justifyContent: "center", backgroundColor: theme.v2.colors.card },
  dotDone: { backgroundColor: theme.v2.colors.card, borderWidth: 1, borderColor: theme.v2.colors.success },
  dotToday: { borderWidth: 1, borderColor: theme.v2.colors.action },
  tick: { ...theme.v2.text.labelMedium, color: theme.v2.colors.success },
  section: { gap: theme.v2.space[8] },
  sectionTitle: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: theme.v2.space[8] },
  badge: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.action },
  track: { height: 6, borderRadius: theme.v2.radius.full, backgroundColor: theme.v2.colors.card, overflow: "hidden" },
  fill: { height: 6, borderRadius: theme.v2.radius.full, backgroundColor: theme.v2.colors.info },
}));
