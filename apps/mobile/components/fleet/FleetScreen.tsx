import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  fleetAccountBadge,
  fleetAccountWindow,
  fleetComputerLine,
  fleetComputerStatus,
  fleetMoveCount,
  fleetSubtitle,
  type FleetTone,
  type MobileFleetAccount,
  type MobileFleetSnapshot,
} from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { SettingsCard, SettingsSectionTitle, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button } from "@/components/ui";
import { FeatureUnsupportedError } from "@/lib/client";

function UsageLine({ label, pct, text, low }: { label: string; pct: number | null; text: string; low: boolean }) {
  return (
    <View style={styles.usage}>
      <Text style={styles.usageLabel}>{label}</Text>
      <View style={styles.track}>{pct === null ? null : <View style={[styles.fill, low ? styles.fillLow : styles.fillOk, { width: `${pct}%` }]} />}</View>
      <Text style={styles.usageText}>{text}</Text>
    </View>
  );
}

/** One account's 5-hour and weekly windows (Fleet, and Usage under Agents and providers). */
export function FleetAccountCard({ account, now }: { account: MobileFleetAccount; now: number }) {
  const badge = fleetAccountBadge(account);
  const low = account.level !== "ok";
  return (
    <View testID={`fleet-account-${account.accountId}`} accessibilityLabel={account.label} style={[styles.account, badge ? styles.accountLow : null]}>
      <View style={styles.accountHead}>
        <Text style={styles.accountLabel}>{account.label}</Text>
        {badge ? <Text style={styles.badge}>{badge}</Text> : null}
      </View>
      <UsageLine label="5 h" pct={account.fiveHourPct} text={fleetAccountWindow(account.fiveHourPct, account.resetsAt, now)} low={low} />
      {account.weeklyPct === null && account.weeklyResetsAt === null ? null : (
        <UsageLine label="Week" pct={account.weeklyPct} text={fleetAccountWindow(account.weeklyPct, account.weeklyResetsAt, now)} low={low} />
      )}
      <Text style={styles.agents}>{`${account.agentCount} ${account.agentCount === 1 ? "agent" : "agents"}${account.stale ? " · may be out of date" : ""}`}</Text>
    </View>
  );
}

/**
 * M17.2 Fleet `3326:219827` on Native: computer health and usage left, with Move
 * for the agents on accounts running low (M17.3 opens from `onMove`).
 */
export function FleetScreen({ computerLabel, data, error, onMove, onRefresh }: {
  computerLabel: string;
  data: MobileFleetSnapshot | undefined;
  error: unknown;
  /** M17.3 Move; the button is hidden until it exists. */
  onMove?: () => void;
  onRefresh: () => void;
}) {
  const now = Date.now();
  const moveCount = data ? fleetMoveCount(data) : 0;
  return (
    <StudioSettingsScreen backLabel="Needs you" title="Fleet" subtitle={data ? fleetSubtitle(data) : undefined}>
      {error ? (
        error instanceof FeatureUnsupportedError
          ? <MBanner tone="info" message={`Update Matrix on ${computerLabel} to see your fleet.`} />
          : <MBanner tone="error" message="Couldn't load your fleet." actionLabel="Retry" onAction={onRefresh} />
      ) : null}
      {data ? (
        <>
          <View style={styles.section}>
            <SettingsSectionTitle>Computers</SettingsSectionTitle>
            <SettingsCard>
              {data.computers.map((computer) => {
                const status = fleetComputerStatus(computer);
                return (
                  <View key={computer.computerId} testID={`fleet-computer-${computer.computerId}`} style={[styles.computer, computer.state === "offline" && styles.dimmed]}>
                    <View style={styles.computerText}>
                      <Text numberOfLines={1} style={styles.name}>{computer.name}</Text>
                      <Text numberOfLines={2} style={styles.detail}>{fleetComputerLine(computer, now)}</Text>
                    </View>
                    <View style={styles.status}>
                      <View style={[styles.dot, styles[status.tone]]} />
                      <Text style={styles.word}>{status.word}</Text>
                    </View>
                  </View>
                );
              })}
            </SettingsCard>
          </View>
          <View style={styles.section}>
            <SettingsSectionTitle>Accounts</SettingsSectionTitle>
            {data.accounts.map((account) => <FleetAccountCard key={account.accountId} account={account} now={now} />)}
          </View>
          {moveCount > 0 && onMove ? <Button label={`Move ${moveCount} ${moveCount === 1 ? "agent" : "agents"}`} fullWidth onPress={onMove} /> : null}
        </>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => {
  const tones: Record<FleetTone, { backgroundColor: string }> = {
    online: { backgroundColor: theme.v2.colors.success },
    waiting: { backgroundColor: theme.v2.colors.info },
    attention: { backgroundColor: theme.v2.colors.action },
    offline: { backgroundColor: theme.v2.colors.textTertiary },
  };
  return {
    section: { gap: theme.v2.space[8] },
    computer: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], minHeight: 60, paddingHorizontal: theme.v2.space[12], paddingVertical: theme.v2.space[8] },
    dimmed: { opacity: 0.6 },
    computerText: { flex: 1, minWidth: 0 },
    name: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
    detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
    status: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[6] },
    dot: { width: 8, height: 8, borderRadius: theme.v2.radius.full },
    word: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
    ...tones,
    account: { gap: theme.v2.space[8], padding: theme.v2.space[12], borderRadius: theme.v2.radius.card, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
    accountLow: { borderColor: theme.v2.colors.action },
    accountHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    accountLabel: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
    badge: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.action },
    usage: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[8] },
    usageLabel: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle, width: 40 },
    track: { flex: 1, height: 6, borderRadius: theme.v2.radius.full, backgroundColor: theme.v2.colors.card, overflow: "hidden" },
    fill: { height: 6, borderRadius: theme.v2.radius.full },
    fillOk: { backgroundColor: theme.v2.colors.success },
    fillLow: { backgroundColor: theme.v2.colors.action },
    usageText: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
    agents: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary },
  };
});
