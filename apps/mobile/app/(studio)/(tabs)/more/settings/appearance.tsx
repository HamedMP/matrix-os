import { Alert, Platform, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { SettingsCard, SettingsLinkRow, SettingsSectionTitle, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { MSegmentedControl } from "@/components/m/SegmentedControl";
import { SettingsSwitchRow } from "@/components/settings/SettingsSurface";
import { useMobileClient } from "@/lib/client";
import type { ThemeChoice } from "@/lib/settings-client";
import { settingsQueryKeys, THEME_LABELS, useAppearanceSettings, useSettingsOwner } from "@/lib/studio/settings-queries";
import { setReduceMotionPreference, useReduceMotionMode } from "@/lib/use-reduce-motion";

const THEMES: readonly ThemeChoice[] = ["system", "light", "dark"];
const IOS = Platform.OS === "ios";

function textSizeOf(fontScale: number): string {
  if (Math.abs(fontScale - 1) < 0.01) return "Default";
  return fontScale > 1 ? "Larger" : "Smaller";
}

/**
 * M12.7 Appearance `3233:10999`. Theme is this phone's stored preference;
 * Reduce motion respects the device setting. Text size follows the device.
 * Terminal theme and app icon have no stored setting on this phone yet, so they are left out.
 */
export default function AppearanceSettingsScreen() {
  const client = useMobileClient();
  const owner = useSettingsOwner();
  const queryClient = useQueryClient();
  const appearance = useAppearanceSettings();
  const motionMode = useReduceMotionMode();
  const { fontScale } = useWindowDimensions();
  const setTheme = useMutation({
    mutationFn: async (theme: ThemeChoice) => {
      const settings = client.settings;
      if (!settings) throw new Error("Theme unavailable.");
      await settings.appearance.set(theme);
      return theme;
    },
    // The control moves only after the preference is stored.
    onSuccess: (theme) => queryClient.setQueryData(settingsQueryKeys.appearance(owner), (current: { theme: ThemeChoice; reduceMotion: boolean } | undefined) => ({ reduceMotion: motionMode !== "off", ...current, theme })),
    onError: (error: Error) => {
      console.warn("[mobile] theme setting failed", error.name);
      Alert.alert("Couldn't update the theme", "Try again in a moment.");
    },
  });
  const setMotion = useMutation({
    mutationFn: setReduceMotionPreference,
    onError: (error: Error) => {
      console.warn("[mobile] Reduce motion setting failed", error.name);
      Alert.alert("Couldn't save Reduce motion", "Try again in a moment.");
    },
  });
  const current = appearance.data?.theme;

  return (
    <StudioSettingsScreen backLabel="Settings" title="Appearance">
      <View style={styles.section}>
        <SettingsSectionTitle>Theme</SettingsSectionTitle>
        <MSegmentedControl
          options={THEMES.map((theme) => ({ id: theme, label: THEME_LABELS[theme] }))}
          selected={current}
          disabled={setTheme.isPending || current === undefined}
          onSelect={(theme) => setTheme.mutate(theme)}
        />
      </View>
      <View style={styles.section}>
        <SettingsSectionTitle>Motion and text</SettingsSectionTitle>
        <SettingsCard>
          <SettingsSwitchRow
            title="Reduce motion"
            detail={motionMode === "system" ? "On in your device settings" : "Skips the animation after approving"}
            value={motionMode !== "off"}
            disabled={motionMode === "system" || setMotion.isPending}
            onValueChange={(enabled) => setMotion.mutate(enabled)}
          />
          <SettingsLinkRow
            label="Text size"
            detail={IOS ? "Follows iOS Dynamic Type" : "Follows the system font size"}
            value={textSizeOf(fontScale)}
          />
        </SettingsCard>
      </View>
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.v2.space[12] },
}));
