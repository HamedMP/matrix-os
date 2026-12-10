import { Linking } from "react-native";
import { useAuth, useUser } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";
import Download04Icon from "@hugeicons/core-free-icons/Download04Icon";
import Logout01Icon from "@hugeicons/core-free-icons/Logout01Icon";
import UserIcon from "@hugeicons/core-free-icons/UserIcon";

import { SettingsCard, SettingsLinkRow, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { confirmSignOut } from "@/lib/confirm-sign-out";

const ACCOUNT_URL = "https://accounts.matrix-os.com/user";

/** Account: who is signed in, account management, sign out, and export or delete (spec 2794 MB-P1). */
export default function StudioAccountScreen() {
  const router = useRouter();
  const { user } = useUser();
  const { getToken, signOut, userId, isSignedIn } = useAuth();
  const name = user?.fullName ?? user?.firstName ?? null;
  const email = user?.primaryEmailAddress?.emailAddress ?? null;

  return (
    <StudioSettingsScreen backLabel="Settings" title="Account" subtitle={email ?? undefined}>
      {isSignedIn ? (
        <SettingsCard>
          <SettingsLinkRow label="Name" icon={UserIcon} value={name ?? "Not set"} />
          <SettingsLinkRow
            label="Manage account"
            icon={ArrowUpRight01Icon}
            detail="Opens in your browser"
            onPress={() => {
              Linking.openURL(ACCOUNT_URL).catch((error: unknown) => {
                console.warn("[mobile] account page did not open", error instanceof Error ? error.name : "unknown");
              });
            }}
          />
        </SettingsCard>
      ) : null}
      <SettingsCard>
        {isSignedIn ? (
          <SettingsLinkRow
            label="Export or delete account data"
            icon={Download04Icon}
            onPress={() => router.push("/(studio)/(tabs)/more/settings/delete-account" as never)}
          />
        ) : null}
        <SettingsLinkRow
          label="Sign out"
          icon={Logout01Icon}
          accessibilityLabel="Sign out"
          onPress={() => confirmSignOut({ ownerId: userId, getToken, signOut, onSignedOut: () => router.replace("/sign-in" as never) })}
        />
      </SettingsCard>
    </StudioSettingsScreen>
  );
}
