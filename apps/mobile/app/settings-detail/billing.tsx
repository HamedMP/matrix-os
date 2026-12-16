import { FREE_PLAN_COPY } from "@matrix-os/contracts/free-plan-copy";
import { ActivityIndicator, Alert, Linking } from "react-native";
import { useUnistyles } from "react-native-unistyles";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";

import { SettingsCardStack, SettingsPage, SettingsRow } from "@/components/settings/SettingsSurface";
import { Icon } from "@/components/ui";
import { planDetailLine } from "@/lib/billing-plan-state";
import { useSettingsBilling } from "@/lib/queries/use-settings-billing";
import { allowsExternalPurchaseLinks } from "@/lib/store-policy";

const PRICING_URL = "https://matrix-os.com/pricing";
const PLAN_NAMES: Record<string, string> = {
  matrix_free: FREE_PLAN_COPY.planName,
  matrix_starter: "Starter",
  matrix_builder: "Builder",
  matrix_max: "Max",
  internal: "Internal",
};

export default function BillingSettingsScreen() {
  const { theme } = useUnistyles();
  const { billing, isPending, isError, openPortal, isOpeningPortal } = useSettingsBilling();
  const entitlement = billing?.entitlement;
  const plan = entitlement
    ? PLAN_NAMES[entitlement.planSlug] ?? entitlement.planSlug
    : isPending ? "Loading…" : isError ? "Unavailable" : "No active plan";
  const freePlan = entitlement?.source === "free";
  const planDetail = billing ? planDetailLine(plan, billing) : plan;

  return (
    <SettingsPage>
      <SettingsCardStack>
        <SettingsRow card title="Current plan" detail={planDetail} />
        {/* Free plan (spec 2691): the sleep rule and a neutral note; self-serve upgrade does not exist yet, so no plan action. */}
        {freePlan ? <SettingsRow card title="Sleep and wake" detail={FREE_PLAN_COPY.sleep} /> : null}
        {freePlan ? <SettingsRow card title="More plans" detail={FREE_PLAN_COPY.morePlans} /> : null}
        {/* Store builds stay read-only: no pricing page or billing portal link. */}
        {allowsExternalPurchaseLinks() && !freePlan ? (
          <SettingsRow
            card
            title="Change plan"
            detail="Opens plan options in your browser"
            accessibilityLabel="Change plan"
            trailing={isOpeningPortal
              ? <ActivityIndicator color={theme.v2.appColors.ink} />
              : <Icon icon={ArrowUpRight01Icon} size={18} color={theme.v2.appColors.muted} />}
            onPress={() => void openChangePlan()}
          />
        ) : null}
      </SettingsCardStack>
    </SettingsPage>
  );

  async function openChangePlan() {
    if (isOpeningPortal || freePlan || !allowsExternalPurchaseLinks()) return;
    if (entitlement?.portalAvailable !== true) {
      await Linking.openURL(PRICING_URL);
      return;
    }
    try {
      await Linking.openURL(await openPortal());
    } catch (error: unknown) {
      console.warn("[mobile] billing portal failed", error instanceof Error ? error.name : "unknown");
      Alert.alert("Billing portal unavailable", "Try again in a moment.");
    }
  }
}
