import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { computerIcon } from "@/components/m/computer-icon";
import { Button, ChevronRightIcon, Icon, IconTile, PressableScale } from "@/components/ui";
import { formatRelativeTime } from "@/lib/relative-time";
import { settingsComputerDetail, settingsComputerStatus, type SettingsComputer } from "@matrix-os/contracts/mobile";

function computerDetail(computer: SettingsComputer, now: Date = new Date()): string {
  return settingsComputerDetail(computer, (at) => formatRelativeTime(at, now));
}

export interface ComputerSettingsRowProps {
  computer: SettingsComputer;
  onOpen?: () => void;
  onWake?: () => void;
  waking?: boolean;
  wakeMessage?: string | null;
}

/** M12.4 computer row: kind icon, label, detail, status dot and word; an asleep free computer offers Wake. */
export function ComputerSettingsRow({ computer, onOpen, onWake, waking = false, wakeMessage }: ComputerSettingsRowProps) {
  const { theme } = useUnistyles();
  const status = settingsComputerStatus(computer);
  const asleep = computer.state === "asleep";
  const details = (
    <>
      <IconTile icon={computerIcon(computer.kind)} size={40} tone="subtle" />
      <View style={styles.text}>
        <Text numberOfLines={1} style={styles.label}>{computer.label}</Text>
        <Text numberOfLines={2} style={styles.detail}>{computerDetail(computer)}</Text>
        {asleep && computer.plan === "free" ? <Text style={styles.plan}>Free plan</Text> : null}
        {wakeMessage ? <Text accessibilityRole="alert" style={styles.detail}>{wakeMessage}</Text> : null}
      </View>
      <View style={styles.status}>
        <View style={[styles.dot, styles[status.tone]]} />
        <Text style={[styles.word, status.tone === "waiting" && styles.wordWaiting]}>{status.word}</Text>
      </View>
      {onOpen ? <Icon icon={ChevronRightIcon} size={18} color={theme.v2.colors.textTertiary} /> : null}
    </>
  );
  return (
    <View testID={`settings-computer-${computer.id}`} style={[styles.row, computer.state === "offline" && styles.dimmed]}>
      {onOpen ? (
        <PressableScale accessibilityRole="button" accessibilityLabel={`Open ${computer.label} in Studio, ${status.word}`} onPress={onOpen} style={styles.details}>
          {details}
        </PressableScale>
      ) : <View style={styles.details}>{details}</View>}
      {asleep && onWake ? <Button label="Wake" variant="secondary" loading={waking} onPress={onWake} /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12] },
  details: { flex: 1, flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], paddingVertical: theme.v2.space[10] },
  dimmed: { opacity: 0.55 },
  text: { flex: 1, minWidth: 0 },
  label: { ...theme.v2.text.bodyMedium, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.caption, color: theme.v2.colors.textSubtle, marginTop: theme.v2.space[2] },
  plan: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary, marginTop: theme.v2.space[2] },
  status: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[6] },
  dot: { width: theme.v2.size.statusDot, height: theme.v2.size.statusDot, borderRadius: theme.v2.radius.full },
  online: { backgroundColor: theme.v2.colors.success },
  waiting: { backgroundColor: theme.v2.colors.info },
  offline: { backgroundColor: theme.v2.colors.textTertiary },
  word: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  wordWaiting: { color: theme.v2.colors.info },
}));
