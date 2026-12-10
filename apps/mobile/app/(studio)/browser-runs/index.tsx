import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { browserRunView, homeComputer, sortBrowserRuns } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { SettingsCard, SettingsLinkRow, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { useStudioComputers } from "@/lib/studio/use-studio-computers";

/** More › Browser runs on Native: what agents are doing on the web, the ones that need you first (M16.1). */
export default function BrowserRunsRoute() {
  const router = useRouter();
  const client = useMobileClient();
  const home = homeComputer(useStudioComputers().computers);
  const runs = useQuery({
    queryKey: ["browser-runs", home?.id ?? ""],
    queryFn: () => client.computer(home!.id).browser.runs(),
    enabled: home !== null,
    refetchInterval: 10_000,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  const sorted = runs.data ? sortBrowserRuns(runs.data) : null;
  return (
    <StudioSettingsScreen backLabel="More" title="Browser runs">
      {runs.error ? <MBanner tone={runs.error instanceof FeatureUnsupportedError ? "info" : "error"} message={runs.error instanceof FeatureUnsupportedError ? "Update Matrix on this computer to see browser runs." : "Couldn't load browser runs."} /> : null}
      {sorted && sorted.length === 0 ? <Text style={styles.empty}>No browser runs yet. When an agent uses the web, it shows here.</Text> : null}
      {sorted && sorted.length > 0 && home ? (
        <SettingsCard>
          {sorted.map((run) => {
            const view = browserRunView(run);
            return (
              <SettingsLinkRow
                key={run.runId}
                label={view.title}
                detail={`${view.status} · ${run.actorLabel} · ${run.computerName}`}
                onPress={() => router.push(`/browser-runs/${encodeURIComponent(home.id)}/${encodeURIComponent(run.runId)}` as never)}
              />
            );
          })}
        </SettingsCard>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  empty: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
}));
