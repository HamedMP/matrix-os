import { Platform, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useAuth, useSession, useUser } from "@clerk/clerk-expo";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import Download04Icon from "@hugeicons/core-free-icons/Download04Icon";
import Logout01Icon from "@hugeicons/core-free-icons/Logout01Icon";
import { ACCOUNT_SCREEN, accountDevicesRow, sessionDeviceLabel, signInMethodsLabel, signOutLabel } from "@matrix-os/contracts/mobile";

import { SettingsCard, SettingsLinkRow, SettingsSectionTitle, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button } from "@/components/ui";
import { confirmSignOut } from "@/lib/confirm-sign-out";

const EXPORT_AND_DELETE = "/(studio)/(tabs)/more/settings/delete-account";
const PLATFORM = Platform.OS === "ios" ? "ios" : "android";
const THIS_DEVICE = PLATFORM === "ios" ? "This iPhone" : "This phone";

/** This account's signed-in devices from Clerk, this phone first. Display only. */
function useAccountDevices() {
  const { user } = useUser();
  const { session } = useSession();
  return useQuery({
    queryKey: ["account-devices", user?.id ?? "", session?.id ?? ""],
    enabled: Boolean(user),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const sessions = await user!.getSessions();
      return accountDevicesRow(sessions.map((entry) => ({
        current: entry.id === session?.id,
        label: sessionDeviceLabel(entry.latestActivity ?? {}),
      })), THIS_DEVICE);
    },
  }).data ?? null;
}

/** M12.10 Account `3233:11519`: who is signed in, export, sign out of this phone, and a separate Delete account. */
export default function StudioAccountScreen() {
  const router = useRouter();
  const { user } = useUser();
  const { getToken, signOut, userId, isSignedIn } = useAuth();
  const devices = useAccountDevices();
  const email = user?.primaryEmailAddress?.emailAddress ?? null;
  const openExportAndDelete = () => router.push(EXPORT_AND_DELETE as never);

  return (
    <StudioSettingsScreen backLabel="Settings" title={ACCOUNT_SCREEN.title}>
      {isSignedIn && user ? (
        <SettingsCard testID="account-card">
          {email ? <SettingsLinkRow label={ACCOUNT_SCREEN.email} value={email} /> : null}
          <SettingsLinkRow
            label={ACCOUNT_SCREEN.signInMethods}
            value={signInMethodsLabel({ providers: user.externalAccounts.map((account) => account.provider), hasPassword: user.passwordEnabled })}
          />
          {devices ? <SettingsLinkRow label={ACCOUNT_SCREEN.devices} detail={devices.detail} value={String(devices.count)} /> : null}
        </SettingsCard>
      ) : null}
      {isSignedIn ? (
        <>
          <SettingsSectionTitle>{ACCOUNT_SCREEN.yourData}</SettingsSectionTitle>
          <SettingsCard>
            <SettingsLinkRow label={ACCOUNT_SCREEN.exportTitle} detail={ACCOUNT_SCREEN.exportDetail} icon={Download04Icon} onPress={openExportAndDelete} />
          </SettingsCard>
        </>
      ) : null}
      <View style={styles.actions}>
        <Button
          variant="secondary"
          size="large"
          fullWidth
          icon={Logout01Icon}
          label={signOutLabel(PLATFORM)}
          onPress={() => confirmSignOut({ ownerId: userId, getToken, signOut, onSignedOut: () => router.replace("/sign-in" as never) })}
        />
        {isSignedIn ? <Button variant="destructive" size="large" fullWidth icon={Delete02Icon} label={ACCOUNT_SCREEN.deleteAccount} onPress={openExportAndDelete} /> : null}
      </View>
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: {
    gap: theme.v2.space[8],
    marginTop: theme.v2.space[16],
  },
}));
