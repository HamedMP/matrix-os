import { ScrollView, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { fleetStripChips, fleetSubtitle, type FleetTone, type MobileFleetSnapshot } from "@matrix-os/contracts/mobile";

import { PressableScale, ProviderLogo } from "@/components/ui";
import { providerArtwork } from "@/lib/provider-logos";

const hasArtwork = (harness: string): harness is keyof typeof providerArtwork => Object.hasOwn(providerArtwork, harness);

/** M/Fleet strip (M17.0 `3325:219386`) on top of Needs you (M17.1): one chip per computer and account. */
export function MFleetStrip({ snapshot, onOpen }: { snapshot: MobileFleetSnapshot; onOpen: () => void }) {
  return (
    <PressableScale accessibilityRole="button" accessibilityLabel={`Fleet: ${fleetSubtitle(snapshot)}`} onPress={onOpen} style={styles.strip}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} pointerEvents="none">
        {fleetStripChips(snapshot).map((chip) => (
          <View key={chip.id} style={[styles.chip, chip.tone === "attention" && styles.chipAttention]}>
            {chip.harness && hasArtwork(chip.harness) ? <ProviderLogo provider={chip.harness} size={14} /> : <View style={[styles.dot, styles[chip.tone]]} />}
            <Text style={[styles.label, chip.tone === "attention" && styles.labelAttention, chip.tone === "offline" && styles.labelOffline]}>{chip.label}</Text>
          </View>
        ))}
      </ScrollView>
    </PressableScale>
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
    strip: { marginBottom: theme.v2.space[8], padding: theme.v2.space[6], borderRadius: theme.v2.radius.field, backgroundColor: theme.v2.colors.card },
    chips: { gap: theme.v2.space[8] },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      gap: theme.v2.space[6],
      paddingHorizontal: theme.v2.space[10],
      paddingVertical: theme.v2.space[6],
      borderRadius: theme.v2.radius.full,
      borderWidth: 1,
      borderColor: theme.v2.colors.borderSubtle,
      backgroundColor: theme.v2.colors.background,
    },
    chipAttention: { borderColor: theme.v2.colors.action },
    dot: { width: 8, height: 8, borderRadius: theme.v2.radius.full },
    ...tones,
    label: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textDefault },
    labelAttention: { color: theme.v2.colors.action },
    labelOffline: { color: theme.v2.colors.textSubtle },
  };
});
