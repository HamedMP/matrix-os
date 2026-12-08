import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MEmptyState } from "@/components/m/EmptyState";
import { Button, Icon, PressableScale } from "@/components/ui";
import { BackIcon } from "@/components/ui/icons";
import { useMobileClient } from "@/lib/client";
import { mTokens } from "@/lib/m-tokens";

/** M9.4 app detail (`3230:9188`) and M9.5-M9.7 install: needed vs optional connections, the consent line, an honest result. */
export function StoreListingScreen({ computerId, listingId, computerLabel }: { computerId: string; listingId: string; computerLabel: string }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const [installing, setInstalling] = useState(false);
  const [result, setResult] = useState<{ tone: "info" | "error"; message: string } | null>(null);
  const listing = useQuery({
    queryKey: ["store-listing", computerId, listingId],
    queryFn: () => client.computer(computerId).store.listing(listingId),
  });
  const card = listing.data;

  const install = async () => {
    setInstalling(true);
    setResult(null);
    try {
      const { skippedOptional } = await client.computer(computerId).store.install(listingId);
      setResult({
        tone: "info",
        message: skippedOptional.length > 0
          ? `Installing on ${computerLabel}. It runs without ${skippedOptional.join(", ")} until you connect them.`
          : `Installing on ${computerLabel}. It shows on the desktop when it's ready.`,
      });
      await queryClient.invalidateQueries({ queryKey: ["store-home", computerId] });
    } catch (error: unknown) {
      console.warn("[store] install failed", error instanceof Error ? error.name : typeof error);
      setResult({ tone: "error", message: "Couldn't start the install. Try again." });
    } finally {
      setInstalling(false);
    }
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <PressableScale accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}>
        <Icon icon={BackIcon} size={22} />
      </PressableScale>
      {listing.isError ? <MEmptyState testID="store-listing-missing" title="This app isn't available" description="It may have been removed from the Store." /> : null}
      {card ? (
        <ScrollView contentContainerStyle={styles.content}>
          <Text accessibilityRole="header" style={styles.name}>{card.name}</Text>
          <Text style={styles.detail}>{`${card.maker} · ${card.rating} · Free`}</Text>
          <Text style={styles.body}>{card.description}</Text>
          {card.highlights.map((line) => <Text key={line} style={styles.body}>{`• ${line}`}</Text>)}
          <Text style={styles.section}>Connections</Text>
          {card.needs.length === 0 && card.optional.length === 0 ? <Text style={styles.detail}>Needs no accounts.</Text> : null}
          {card.needs.length > 0 ? <Text testID="store-needs" style={styles.body}>{`Needs ${card.needs.join(", ")}`}</Text> : null}
          {card.optional.length > 0 ? <Text testID="store-optional" style={styles.detail}>{`Works better with ${card.optional.join(", ")} (optional)`}</Text> : null}
          <Text style={styles.detail}>{`Its data stays on ${computerLabel}. Installing is your consent to the connections above.`}</Text>
          {result ? <MBanner testID="store-install-result" tone={result.tone} message={result.message} /> : null}
          {card.installed ? (
            <Text testID="store-installed" style={styles.body}>{`Installed on ${computerLabel}.`}</Text>
          ) : (
            <Button testID="store-install" label="Install" fullWidth loading={installing} disabled={installing || result?.tone === "info"} onPress={() => void install()} />
          )}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  back: { width: mTokens.touch, height: mTokens.touch, alignItems: "center", justifyContent: "center", marginLeft: theme.v2.space[8] },
  content: { padding: mTokens.margin, gap: theme.v2.space[8] },
  name: { ...theme.v2.text.heading, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  body: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  section: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle, paddingTop: theme.v2.space[12] },
}));
