import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import type { PaywallRegionChoice } from "@/lib/app-store/plans";
import { ChoiceCard } from "./ChoiceCard";

/** A radio list of regions, the one nearest the device tagged "Closest". */
export function RegionChoices({ choices, selected, onChoose, disabled = false }: {
  choices: PaywallRegionChoice[];
  selected: MatrixHostedBillingRegionSlug | null;
  onChoose: (regionSlug: MatrixHostedBillingRegionSlug) => void;
  disabled?: boolean;
}) {
  return (
    <View accessibilityRole="radiogroup" style={styles.list}>
      {choices.map((choice) => (
        <ChoiceCard
          key={choice.regionSlug}
          testID={`region-${choice.regionSlug}`}
          title={`${choice.flag}  ${choice.label}`}
          tag={choice.closest ? "Closest" : undefined}
          accessibilityLabel={choice.closest ? `${choice.label}, closest` : choice.label}
          selected={choice.regionSlug === selected}
          disabled={disabled}
          onSelect={() => onChoose(choice.regionSlug)}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  list: {
    gap: theme.v2.space[10],
  },
}));
