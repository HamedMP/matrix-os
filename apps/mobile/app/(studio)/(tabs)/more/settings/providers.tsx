import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRouter } from "expo-router";

import { MBanner } from "@/components/m/Banner";
import { SettingsCard, SettingsLinkRow, SettingsSectionTitle, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { ProviderLogo } from "@/components/ui";
import { providerArtwork, type ArtworkProvider } from "@/lib/provider-logos";
import { providerRowDetail, type ProviderHarnessRow } from "@matrix-os/contracts/mobile";

import { FleetAccountCard } from "@/components/fleet/FleetScreen";
import { useHomeFleet } from "@/lib/fleet/use-home-fleet";
import { useProviderHarnesses } from "@/lib/studio/settings-queries";

function logoOf(harness: ProviderHarnessRow): ArtworkProvider | null {
  const kind = harness.kind ?? harness.id;
  return kind in providerArtwork ? (kind as ArtworkProvider) : null;
}

/**
 * M12.5 Agents and providers `3233:10782`. Every value comes from the one
 * Provider V3 snapshot read; nothing here infers sign-in or funding itself.
 */
export default function ProvidersSettingsScreen() {
  const router = useRouter();
  const providers = useProviderHarnesses();
  const harnesses = providers.data?.harnesses;
  const usage = providers.data?.usage;
  // V3 carries one allowance per account; the 5-hour and weekly windows come from mission control's fleet.
  const fleet = useHomeFleet();
  const now = Date.now();

  return (
    <StudioSettingsScreen backLabel="Settings" title="Agents and providers" subtitle="Harnesses, accounts and what pays for each run">
      {providers.isError ? (
        <MBanner tone="error" message="Couldn't load agents and providers." actionLabel="Retry" onAction={() => void providers.refetch()} />
      ) : null}
      {harnesses ? (
        <View style={styles.section}>
          <SettingsSectionTitle>Harnesses</SettingsSectionTitle>
          {harnesses.length === 0 ? <Text style={styles.empty}>No harnesses on this computer yet.</Text> : (
            <SettingsCard>
              {harnesses.map((harness) => {
                const logo = logoOf(harness);
                return (
                  <SettingsLinkRow
                    key={harness.id}
                    label={harness.name}
                    detail={providerRowDetail(harness)}
                    leading={logo ? <View style={styles.logo}><ProviderLogo provider={logo} size={22} /></View> : undefined}
                    value={harness.paidThrough ? `Paid through ${harness.paidThrough}` : harness.canSignIn ? "Sign in" : undefined}
                    valueTone={harness.canSignIn && !harness.paidThrough ? "action" : "default"}
                    accessibilityLabel={harness.canSignIn ? `Sign in to ${harness.name}` : undefined}
                    // Harness sign-in runs in a terminal on the computer (MB-P1).
                    onPress={harness.canSignIn ? () => router.push("/terminal" as never) : undefined}
                  />
                );
              })}
            </SettingsCard>
          )}
          {harnesses.some((harness) => harness.canSignIn) ? (
            <Text style={styles.empty}>Sign in opens a terminal on this computer, where the harness asks you to log in.</Text>
          ) : null}
        </View>
      ) : null}
      {usage && usage.length > 0 ? (
        <View style={styles.section}>
          <SettingsSectionTitle>Usage</SettingsSectionTitle>
          <SettingsCard>
            {usage.map((row) => (
              <View key={row.id} testID={`usage-${row.id}`} style={styles.usageRow}>
                <View style={styles.usageHead}>
                  <Text style={styles.usageAccount}>{row.account}</Text>
                  <Text style={styles.usagePrimary}>{row.primary}</Text>
                </View>
                {row.usedPct !== null ? (
                  <View accessible accessibilityRole="progressbar" accessibilityLabel={`${row.account} used`} accessibilityValue={{ min: 0, max: 100, now: row.usedPct }} style={styles.track}>
                    <View style={[styles.fill, row.usedPct >= 80 ? styles.fillLow : styles.fillOk, { width: `${row.usedPct}%` }]} />
                  </View>
                ) : null}
                <Text style={styles.empty}>{[row.harness, row.secondary, row.stale ? "May be out of date" : null].filter(Boolean).join(" · ")}</Text>
              </View>
            ))}
          </SettingsCard>
          {fleet.snapshot && fleet.snapshot.accounts.length > 0 ? (
            <>
              <Text style={styles.empty}>5-hour and weekly windows</Text>
              {fleet.snapshot.accounts.map((account) => <FleetAccountCard key={account.accountId} account={account} now={now} />)}
            </>
          ) : null}
        </View>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.v2.space[12] },
  usageRow: { gap: theme.v2.space[6], padding: theme.v2.space[12] },
  usageHead: { flexDirection: "row", justifyContent: "space-between" },
  usageAccount: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  usagePrimary: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  track: { height: 6, borderRadius: theme.v2.radius.full, backgroundColor: theme.v2.colors.card, overflow: "hidden" },
  fill: { height: 6, borderRadius: theme.v2.radius.full },
  fillOk: { backgroundColor: theme.v2.colors.success },
  fillLow: { backgroundColor: theme.v2.colors.action },
  empty: { ...theme.v2.text.caption, color: theme.v2.colors.textSubtle },
  logo: {
    width: 36,
    height: 36,
    borderRadius: theme.v2.radius.control,
    borderWidth: 1,
    borderColor: theme.v2.colors.borderHairline,
    alignItems: "center",
    justifyContent: "center",
  },
}));
