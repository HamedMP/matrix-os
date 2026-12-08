import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import type { StoreCard } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { Icon, PressableScale } from "@/components/ui";
import { BackIcon } from "@/components/ui/icons";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { mTokens } from "@/lib/m-tokens";

export function storeListingHref(computerId: string, listingId: string): string {
  return `/store/${encodeURIComponent(computerId)}/${encodeURIComponent(listingId)}`;
}

function StoreRow({ card, onPress }: { card: StoreCard; onPress: () => void }) {
  return (
    <PressableScale testID={`store-row-${card.id}`} accessibilityRole="button" accessibilityLabel={`${card.name}, ${card.tagline}, ${card.maker}${card.installed ? ", installed" : ""}`} onPress={onPress} style={styles.row}>
      <View style={styles.text}>
        <Text numberOfLines={1} style={styles.name}>{card.name}</Text>
        <Text numberOfLines={2} style={styles.detail}>{card.tagline}</Text>
        <Text numberOfLines={1} style={styles.meta}>{`${card.maker} · ${card.rating}`}</Text>
      </View>
      <Text style={styles.badge}>{card.installed ? "Installed" : "Free"}</Text>
    </PressableScale>
  );
}

/** M9.1 Store home (`3230:8850`) and M9.3 search (`3230:9043`), one column, free apps only. */
export function StoreHomeScreen({ computerId, computerLabel }: { computerId: string | null; computerLabel: string }) {
  const { theme } = useUnistyles();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const client = useMobileClient();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const home = useQuery({
    queryKey: ["store-home", computerId],
    queryFn: () => client.computer(computerId as string).store.home(),
    enabled: computerId !== null,
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  const search = useQuery({
    queryKey: ["store-search", computerId, submitted],
    queryFn: () => client.computer(computerId as string).store.search(submitted),
    enabled: computerId !== null && submitted.length > 0,
  });
  const open = (card: StoreCard) => {
    if (computerId) router.push(storeListingHref(computerId, card.id) as never);
  };
  return (
    <ScrollView style={[styles.screen, { paddingTop: insets.top }]} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <PressableScale accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}>
          <Icon icon={BackIcon} size={22} />
        </PressableScale>
        <Text accessibilityRole="header" style={styles.title}>Store</Text>
      </View>
      <TextInput testID="store-search" accessibilityLabel="Search the Store" value={query} onChangeText={setQuery} onSubmitEditing={() => setSubmitted(query.trim())} returnKeyType="search" placeholder="Search apps" placeholderTextColor={theme.v2.colors.textTertiary} style={styles.input} maxLength={120} />
      {home.error instanceof FeatureUnsupportedError ? <MBanner testID="store-unsupported" tone="info" message={`Update Matrix on ${computerLabel} to browse the Store from the phone.`} /> : null}
      {home.isError && !(home.error instanceof FeatureUnsupportedError) ? <MBanner tone="error" message="Couldn't load the Store." actionLabel="Retry" onAction={() => void home.refetch()} /> : null}
      {submitted ? (
        <View testID="store-results">
          <Text style={styles.section}>{`Results for "${submitted}"`}</Text>
          {search.data?.length === 0 ? <Text testID="store-no-results" style={styles.detail}>No apps match. Ask a rabbit to build it for you.</Text> : null}
          {search.data?.map((card) => <StoreRow key={card.id} card={card} onPress={() => open(card)} />)}
        </View>
      ) : home.data ? (
        <>
          {home.data.stale ? <Text style={styles.meta}>Showing the last copy of the Store.</Text> : null}
          {home.data.featured ? <StoreRow card={home.data.featured} onPress={() => open(home.data!.featured as StoreCard)} /> : null}
          {home.data.sections.map((section) => (
            <View key={section.id} testID={`store-section-${section.id}`}>
              <Text accessibilityRole="header" style={styles.section}>{section.title}</Text>
              {section.state === "error" ? <Text style={styles.detail}>{"This section didn't load."}</Text> : null}
              {section.items.map((card) => <StoreRow key={card.id} card={card} onPress={() => open(card)} />)}
            </View>
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  content: { paddingHorizontal: mTokens.margin, paddingBottom: theme.v2.space[24], gap: theme.v2.space[8] },
  header: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[8] },
  back: { width: mTokens.touch, height: mTokens.touch, alignItems: "center", justifyContent: "center" },
  title: { ...theme.v2.text.title, color: theme.v2.colors.textDefault },
  input: { ...theme.v2.text.body, minHeight: mTokens.touch, paddingHorizontal: theme.v2.space[12], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card, color: theme.v2.colors.textDefault },
  section: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle, paddingTop: theme.v2.space[12] },
  row: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], minHeight: 64, paddingVertical: theme.v2.space[8] },
  text: { flex: 1, minWidth: 0 },
  name: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
  detail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  meta: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary },
  badge: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textSubtle },
}));
