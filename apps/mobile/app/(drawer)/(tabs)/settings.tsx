import { Alert } from "react-native";
import { useAuth } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import ComputerSettingsIcon from "@hugeicons/core-free-icons/ComputerSettingsIcon";
import CreditCardIcon from "@hugeicons/core-free-icons/CreditCardIcon";
import HelpCircleIcon from "@hugeicons/core-free-icons/HelpCircleIcon";
import LaptopIcon from "@hugeicons/core-free-icons/LaptopIcon";
import Logout01Icon from "@hugeicons/core-free-icons/Logout01Icon";
import SecurityCheckIcon from "@hugeicons/core-free-icons/SecurityCheckIcon";
import Settings02Icon from "@hugeicons/core-free-icons/Settings02Icon";
import UserIcon from "@hugeicons/core-free-icons/UserIcon";

import { Page } from "@/components/shell/Page";
import { TabScreen } from "@/components/shell/TabScreen";
import { SettingsCardStack, SettingsRow } from "@/components/settings/SettingsSurface";
import { ConnectAppsIcon } from "@/components/ui";
import { signOutWithNotifications } from "@/lib/notifications/sign-out";
import { resetAnalytics } from "@/lib/analytics";
import { clearAllScrollback } from "@/lib/terminal-scrollback";

export default function SettingsTab() {
  return (
    <TabScreen>
      <SettingsScreen />
    </TabScreen>
  );
}

function SettingsScreen() {
  const router = useRouter();
  const { signOut, getToken, userId } = useAuth();

  function confirmSignOut() {
    Alert.alert("Sign out?", "You’ll return to the sign-in screen.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign out",
        style: "destructive",
        onPress: () => {
          clearAllScrollback();
          resetAnalytics();
          void signOutWithNotifications({ ownerId: userId, getToken, signOut })
            .then(() => router.replace("/sign-in" as never))
            .catch((error: unknown) => {
              console.warn("[mobile] sign-out failed", error instanceof Error ? error.name : "unknown");
              Alert.alert("Sign out failed", "Try again in a moment.");
            });
        },
      },
    ]);
  }

  return (
    <Page title="Settings" subtitle="Manage Matrix OS and your account">
      <SettingsCardStack>
        <SettingsRow
          card
          title="System"
          detail="Versions and model information"
          icon={ComputerSettingsIcon}
          onPress={() => router.push("/settings-detail/system" as never)}
        />
        <SettingsRow
          card
          title="Computers"
          detail="Your computers and connected servers"
          icon={LaptopIcon}
          onPress={() => router.push("/settings-detail/computers" as never)}
        />
        <SettingsRow
          card
          title="Account"
          detail="Profile and account management"
          icon={UserIcon}
          onPress={() => router.push("/settings-detail/account" as never)}
        />
        <SettingsRow
          card
          title="App settings"
          detail="Theme, security, and notifications"
          icon={Settings02Icon}
          onPress={() => router.push("/settings-detail/app-settings" as never)}
        />
        <SettingsRow
          card
          title="Connect Apps"
          detail="Accounts and tools Matrix can use"
          icon={ConnectAppsIcon}
          onPress={() => router.push("/settings-detail/connect-apps" as never)}
        />
        <SettingsRow
          card
          title="App permissions"
          detail="Sensitive things you allowed apps to do"
          icon={SecurityCheckIcon}
          onPress={() => router.push("/settings-detail/app-permissions" as never)}
        />
        <SettingsRow
          card
          title="Billing"
          detail="Plan and subscription"
          icon={CreditCardIcon}
          onPress={() => router.push("/settings-detail/billing" as never)}
        />
        <SettingsRow
          card
          title="Help"
          detail="Docs, support, privacy, and terms"
          icon={HelpCircleIcon}
          onPress={() => router.push("/settings-detail/help" as never)}
        />
        <SettingsRow
          card
          title="Sign out"
          icon={Logout01Icon}
          tone="danger"
          accessibilityLabel="Sign out"
          onPress={confirmSignOut}
        />
      </SettingsCardStack>
    </Page>
  );
}
