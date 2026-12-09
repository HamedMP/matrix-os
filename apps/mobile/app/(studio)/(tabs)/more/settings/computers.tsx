import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";

import { MBanner } from "@/components/m/Banner";
import { AddIcon } from "@/components/m/icons";
import { AddComputerSheet } from "@/components/studio-settings/AddComputerSheet";
import { ComputerSettingsRow } from "@/components/studio-settings/ComputerSettingsRow";
import { StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button } from "@/components/ui";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import type { SettingsComputer } from "@/lib/settings-client";
import { settingsQueryKeys, useSettingsComputers, useSettingsOwner } from "@/lib/studio/settings-queries";

function subtitleOf(computers: readonly SettingsComputer[] | undefined): string | undefined {
  if (!computers) return undefined;
  const total = `${computers.length} ${computers.length === 1 ? "computer" : "computers"}`;
  const free = computers.filter((computer) => computer.plan === "free").length;
  return free > 0 ? `${total} · ${free} free cloud ${free === 1 ? "computer" : "computers"}` : total;
}

/** M12.4 Computers `3233:10646`. Native shows no upgrade or always-on offer (MB-P1). */
export default function ComputersSettingsScreen() {
  const router = useRouter();
  const client = useMobileClient();
  const owner = useSettingsOwner();
  const queryClient = useQueryClient();
  const computers = useSettingsComputers();
  const [adding, setAdding] = useState(false);
  const [wakeMessage, setWakeMessage] = useState<{ id: string; text: string } | null>(null);
  const wake = useMutation({
    mutationFn: async (id: string) => {
      const settings = client.settings;
      if (!settings) throw new FeatureUnsupportedError();
      await settings.computers.wake(id);
    },
    onMutate: () => setWakeMessage(null),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: settingsQueryKeys.computers(owner) }),
    onError: (error: Error, id) => {
      console.warn("[mobile] wake failed", error.name);
      setWakeMessage({
        id,
        text: error instanceof FeatureUnsupportedError ? "Wake is not available for this computer yet." : "Couldn't wake this computer. Try again.",
      });
    },
  });
  const list = computers.data?.computers;

  return (
    <StudioSettingsScreen
      backLabel="Settings"
      title="Computers"
      subtitle={subtitleOf(list)}
      actions={[{ icon: AddIcon, label: "Add computer", onPress: () => setAdding(true) }]}
    >
      {computers.isError ? (
        <MBanner tone="error" message="Couldn't load your computers." actionLabel="Retry" onAction={() => void computers.refetch()} />
      ) : null}
      {list?.length === 0 ? <Text style={styles.empty}>No computers yet. Add one below.</Text> : null}
      {list ? (
        <View>
          {list.map((computer) => (
            <ComputerSettingsRow
              key={computer.id}
              computer={computer}
              onWake={() => wake.mutate(computer.id)}
              waking={wake.isPending && wake.variables === computer.id}
              wakeMessage={wakeMessage?.id === computer.id ? wakeMessage.text : null}
            />
          ))}
        </View>
      ) : null}
      <Button label="Add a computer" icon={AddIcon} variant="secondary" size="large" fullWidth onPress={() => setAdding(true)} />
      <AddComputerSheet
        visible={adding}
        onClose={() => setAdding(false)}
        onConnectMatrixComputer={() => router.push("/sign-in-computer" as never)}
        onPairWithCode={() => router.push("/(studio)/(tabs)/more/settings/pair" as never)}
      />
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  empty: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
}));
