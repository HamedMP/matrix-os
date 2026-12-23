import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { MatrixHostedBillingRegionSlug } from "@matrix-os/contracts";

import { AuthStatusScreen } from "@/components/auth/AuthStatusScreen";
import { Button } from "@/components/ui/Button";
import { GlobeIcon } from "@/components/ui/icons";
import type { PaywallRegionChoice } from "@/lib/app-store/plans";
import { RegionChoices } from "./RegionChoices";

/**
 * 6.1's region step on its own: an App Store plan that reached the server
 * without a region (bought on another device, or after its intent expired)
 * picks one before its computer is built. The first choice stands.
 */
export function RegionStepScreen({ choices, selected, onChoose, onContinue, working, error, menu }: {
  choices: PaywallRegionChoice[];
  selected: MatrixHostedBillingRegionSlug | null;
  onChoose: (regionSlug: MatrixHostedBillingRegionSlug) => void;
  onContinue: () => void;
  working: boolean;
  /** Fixed copy for a choice the server did not take. */
  error: string | null;
  menu: ReactNode;
}) {
  return (
    <AuthStatusScreen
      testID="paywall-region-step"
      icon={GlobeIcon}
      title="Choose where your computer runs"
      body="Your plan is active. Pick the region your computer runs in. You can’t change it later."
      menu={menu}
      actions={<Button label="Continue" size="large" fullWidth loading={working} disabled={!selected || working} onPress={onContinue} />}
    >
      <View style={styles.choices}>
        <RegionChoices choices={choices} selected={selected} onChoose={onChoose} disabled={working} />
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </AuthStatusScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  choices: {
    alignSelf: "stretch",
  },
  error: {
    ...theme.v2.text.caption,
    color: theme.v2.colors.danger,
    textAlign: "center",
  },
}));
