import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRouter } from "expo-router";

import { MBanner } from "@/components/m/Banner";
import { SettingsCard, SettingsLinkRow, SettingsSectionTitle, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { ProviderLogo } from "@/components/ui";
import { providerArtwork, type ArtworkProvider } from "@/lib/provider-logos";
import type { ProviderHarnessRow } from "@/lib/settings-client";
import { useProviderHarnesses } from "@/lib/studio/settings-queries";

function logoOf(harness: ProviderHarnessRow): ArtworkProvider | null {
  const kind = harness.kind ?? harness.id;
  return kind in providerArtwork ? (kind as ArtworkProvider) : null;
}

function detailOf(harness: ProviderHarnessRow): string {
  return harness.account ? `${harness.account} · ${harness.status}` : harness.status;
}

/**
 * M12.5 Agents and providers `3233:10782`. Every value comes from the one
 * Provider V3 snapshot read; nothing here infers sign-in or funding itself.
 */
export default function ProvidersSettingsScreen() {
  const router = useRouter();
  const providers = useProviderHarnesses();
  const harnesses = providers.data?.harnesses;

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
                    detail={detailOf(harness)}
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
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.v2.space[12] },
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
