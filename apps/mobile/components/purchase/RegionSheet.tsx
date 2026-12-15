import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import type { MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { Sheet } from "@/components/ui/Sheet";
import type { PaywallRegionChoice } from "@/lib/app-store/plans";
import { RegionChoices } from "./RegionChoices";

/** 6.1 "Change": the regions the picked plan is sold in. Choosing one closes the sheet. */
export function RegionSheet({ visible, choices, selected, onChoose, onClose }: {
  visible: boolean;
  choices: PaywallRegionChoice[];
  selected: MatrixHostedBillingRegionSlug | null;
  onChoose: (regionSlug: MatrixHostedBillingRegionSlug) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Sheet visible={visible} onClose={onClose} showDragIndicator testID="paywall-region-sheet">
      <View style={[styles.content, { paddingBottom: insets.bottom + 16 }]}>
        <Text accessibilityRole="header" style={styles.title}>Where your computer runs</Text>
        <RegionChoices choices={choices} selected={selected} onChoose={onChoose} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    gap: theme.v2.space[16],
    paddingTop: theme.v2.space[24],
    paddingHorizontal: theme.v2.space[20],
  },
  title: {
    ...theme.v2.text.headline,
    color: theme.v2.colors.textDefault,
  },
}));
