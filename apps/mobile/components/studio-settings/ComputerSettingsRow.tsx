import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { computerIcon } from "@/components/m/computer-icon";
import { Button, IconTile } from "@/components/ui";
import { formatRelativeTime } from "@/lib/relative-time";
import type { SettingsComputer } from "@/lib/settings-client";

const KIND_DETAIL: Record<SettingsComputer["kind"], string> = {
  customer: "Matrix cloud",
  preview: "Preview computer",
  owned: "Paired",
  self_hosted: "Self-hosted",
};

type DotTone = "online" | "waiting" | "offline";

/** The status word beside the dot: asleep and retrying are blue and never read as Offline (MB-P1). */
export function computerStatus(computer: SettingsComputer): { word: string; tone: DotTone } {
  switch (computer.state) {
    case "online": return { word: "Online", tone: "online" };
    case "starting": return { word: "Starting", tone: "waiting" };
    case "asleep": return { word: "Asleep", tone: "waiting" };
    case "retrying": return { word: computer.retryCount ? `Retry ${computer.retryCount}` : "Retrying", tone: "waiting" };
    case "offline": return { word: "Offline", tone: "offline" };
  }
}

export function computerDetail(computer: SettingsComputer, now: Date = new Date()): string {
  const parts = [computer.plan === "free" ? "Free" : KIND_DETAIL[computer.kind]];
  if (computer.state === "asleep") parts.push("sleeps when idle");
  if (computer.state === "offline" && computer.lastSeenAt) parts.push(`last seen ${formatRelativeTime(computer.lastSeenAt, now)}`);
  return parts.join(" · ");
}

export interface ComputerSettingsRowProps {
  computer: SettingsComputer;
  onWake?: () => void;
  waking?: boolean;
  wakeMessage?: string | null;
}

/** M12.4 computer row: kind icon, label, detail, status dot and word; an asleep free computer offers Wake. */
export function ComputerSettingsRow({ computer, onWake, waking = false, wakeMessage }: ComputerSettingsRowProps) {
  const status = computerStatus(computer);
  const asleep = computer.state === "asleep";
  return (
    <View testID={`settings-computer-${computer.id}`} style={[styles.row, computer.state === "offline" && styles.dimmed]}>
      <IconTile icon={computerIcon(computer.kind)} size={40} tone="subtle" />
      <View style={styles.text}>
        <Text numberOfLines={1} style={styles.label}>{computer.label}</Text>
        <Text numberOfLines={2} style={styles.detail}>{computerDetail(computer)}</Text>
        {asleep && computer.plan === "free" ? <Text style={styles.plan}>Free plan</Text> : null}
        {wakeMessage ? <Text accessibilityRole="alert" style={styles.detail}>{wakeMessage}</Text> : null}
      </View>
      <View style={styles.trailing}>
        <View style={styles.status}>
          <View style={[styles.dot, styles[status.tone]]} />
          <Text style={[styles.word, status.tone === "waiting" && styles.wordWaiting]}>{status.word}</Text>
        </View>
        {asleep && onWake ? <Button label="Wake" variant="secondary" loading={waking} onPress={onWake} /> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], paddingVertical: theme.v2.space[10] },
  dimmed: { opacity: 0.55 },
  text: { flex: 1, minWidth: 0 },
  label: { ...theme.v2.text.bodyMedium, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.caption, color: theme.v2.colors.textSubtle, marginTop: theme.v2.space[2] },
  plan: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary, marginTop: theme.v2.space[2] },
  trailing: { alignItems: "flex-end", gap: theme.v2.space[6] },
  status: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[6] },
  dot: { width: theme.v2.size.statusDot, height: theme.v2.size.statusDot, borderRadius: theme.v2.radius.full },
  online: { backgroundColor: theme.v2.colors.success },
  waiting: { backgroundColor: theme.v2.colors.info },
  offline: { backgroundColor: theme.v2.colors.textTertiary },
  word: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  wordWaiting: { color: theme.v2.colors.info },
}));
