import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useUser } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import ComputerIcon from "@hugeicons/core-free-icons/ComputerIcon";
import CreditCardIcon from "@hugeicons/core-free-icons/CreditCardIcon";
import Key01Icon from "@hugeicons/core-free-icons/Key01Icon";
import Notification01Icon from "@hugeicons/core-free-icons/Notification01Icon";
import PaintBoardIcon from "@hugeicons/core-free-icons/PaintBoardIcon";
import RabbitIcon from "@hugeicons/core-free-icons/RabbitIcon";
import RoboticIcon from "@hugeicons/core-free-icons/RoboticIcon";
import UserIcon from "@hugeicons/core-free-icons/UserIcon";

import { SettingsCard, SettingsLinkRow, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import {
  THEME_LABELS,
  useAppearanceSettings,
  useBillingPlan,
  useProviderHarnesses,
  useSettingsComputers,
} from "@/lib/studio/settings-queries";

const SETTINGS = "/(studio)/(tabs)/more/settings";

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? `${parts[0]![0]}${parts[parts.length - 1]![0]}` : (parts[0] ?? "").slice(0, 2);
  return letters.toUpperCase() || "?";
}

/**
 * M12.2 Settings home `3233:10423` (dark `3233:10608`). The sections hidden on
 * desktop (Channels, Skills, Security, Cron, Plugins) have no row here.
 */
export default function StudioSettingsIndex() {
  const router = useRouter();
  const { user } = useUser();
  const computers = useSettingsComputers();
  const billing = useBillingPlan();
  const providers = useProviderHarnesses();
  const appearance = useAppearanceSettings();
  const open = (href: string) => () => router.push(href as never);

  const name = user?.fullName ?? user?.firstName ?? user?.username ?? null;
  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const plan = billing.data?.plan ?? null;
  const profileDetail = [email, plan ? `${plan} plan` : null].filter(Boolean).join(" · ");
  const ready = providers.data?.harnesses.filter((harness) => harness.status === "Ready").length;
  const computerCount = computers.data?.computers.length;

  return (
    <StudioSettingsScreen backLabel="More" title="Settings">
      {name || email ? (
        <SettingsCard>
          <SettingsLinkRow
            label={name ?? email ?? "Account"}
            detail={name ? profileDetail : plan ? `${plan} plan` : undefined}
            leading={(
              <View style={styles.avatar} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <Text style={styles.initials}>{initialsOf(name ?? email ?? "")}</Text>
              </View>
            )}
            accessibilityLabel="Open your profile"
            onPress={open(`${SETTINGS}/account`)}
          />
        </SettingsCard>
      ) : null}
      <SettingsCard>
        <SettingsLinkRow label="Computers" icon={ComputerIcon} value={computerCount === undefined ? undefined : String(computerCount)} onPress={open(`${SETTINGS}/computers`)} />
        <SettingsLinkRow label="Agents and providers" icon={RoboticIcon} value={ready === undefined ? undefined : `${ready} ready`} onPress={open(`${SETTINGS}/providers`)} />
        <SettingsLinkRow label="Rabbits and approvals" icon={RabbitIcon} onPress={open("/(studio)/(tabs)/rabbits")} />
      </SettingsCard>
      <SettingsCard>
        <SettingsLinkRow label="Notifications" icon={Notification01Icon} onPress={open(`${SETTINGS}/notifications`)} />
        <SettingsLinkRow label="Appearance" icon={PaintBoardIcon} value={appearance.data ? THEME_LABELS[appearance.data.theme] : undefined} onPress={open(`${SETTINGS}/appearance`)} />
        {/* No Studio identity screen yet: this opens today's Settings. */}
        <SettingsLinkRow label="Identity and personality" icon={UserIcon} onPress={open("/settings")} />
      </SettingsCard>
      <SettingsCard>
        <SettingsLinkRow label="Billing" icon={CreditCardIcon} value={plan ?? undefined} onPress={open("/settings-detail/billing")} />
        <SettingsLinkRow label="Account" icon={Key01Icon} onPress={open(`${SETTINGS}/account`)} />
      </SettingsCard>
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  avatar: {
    width: 48,
    height: 48,
    borderRadius: theme.v2.radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.v2.colors.info,
  },
  initials: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textInverse },
}));
