import { Alert, Platform, Text, useWindowDimensions, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { SettingsCard, SettingsLinkRow, SettingsSectionTitle, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { PressableScale } from "@/components/ui";
import { useMobileClient } from "@/lib/client";
import type { ThemeChoice } from "@/lib/settings-client";
import { settingsQueryKeys, THEME_LABELS, useAppearanceSettings, useSettingsOwner } from "@/lib/studio/settings-queries";
import { useReduceMotion } from "@/lib/use-reduce-motion";

const THEMES: readonly ThemeChoice[] = ["system", "light", "dark"];
const IOS = Platform.OS === "ios";

function textSizeOf(fontScale: number): string {
  if (Math.abs(fontScale - 1) < 0.01) return "Default";
  return fontScale > 1 ? "Larger" : "Smaller";
}

/**
 * M12.7 Appearance `3233:10999`. Theme is this phone's stored preference;
 * Reduce motion and text size follow the system and are shown, not set, here.
 * Terminal theme and app icon have no stored setting on this phone yet, so they are left out.
 */
export default function AppearanceSettingsScreen() {
  const client = useMobileClient();
  const owner = useSettingsOwner();
  const queryClient = useQueryClient();
  const appearance = useAppearanceSettings();
  const reduceMotion = useReduceMotion();
  const { fontScale } = useWindowDimensions();
  const setTheme = useMutation({
    mutationFn: async (theme: ThemeChoice) => {
      const settings = client.settings;
      if (!settings) throw new Error("Theme unavailable.");
      await settings.appearance.set(theme);
      return theme;
    },
    // The control moves only after the preference is stored.
    onSuccess: (theme) => queryClient.setQueryData(settingsQueryKeys.appearance(owner), (current: { theme: ThemeChoice; reduceMotion: boolean } | undefined) => ({ reduceMotion, ...current, theme })),
    onError: (error: Error) => {
      console.warn("[mobile] theme setting failed", error.name);
      Alert.alert("Couldn't update the theme", "Try again in a moment.");
    },
  });
  const current = appearance.data?.theme;

  return (
    <StudioSettingsScreen backLabel="Settings" title="Appearance">
      <View style={styles.section}>
        <SettingsSectionTitle>Theme</SettingsSectionTitle>
        <View accessibilityRole="radiogroup" style={styles.segments}>
          {THEMES.map((theme) => {
            const selected = current === theme;
            return (
              <PressableScale
                key={theme}
                accessibilityRole="radio"
                accessibilityLabel={THEME_LABELS[theme]}
                accessibilityState={{ selected, disabled: setTheme.isPending }}
                disabled={setTheme.isPending || current === undefined}
                onPress={() => { if (!selected) setTheme.mutate(theme); }}
                style={[styles.segment, selected && styles.segmentSelected]}
              >
                <Text style={[styles.segmentLabel, selected && styles.segmentLabelSelected]}>{THEME_LABELS[theme]}</Text>
              </PressableScale>
            );
          })}
        </View>
      </View>
      <View style={styles.section}>
        <SettingsSectionTitle>Motion and text</SettingsSectionTitle>
        <SettingsCard>
          <SettingsLinkRow
            label="Reduce motion"
            detail={IOS ? "Follows iOS Reduce Motion. Skips hatch, approve and winner animations" : "Follows the system setting. Skips hatch, approve and winner animations"}
            value={reduceMotion ? "On" : "Off"}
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
  segments: {
    flexDirection: "row",
    padding: theme.v2.space[2],
    borderRadius: theme.v2.radius.control,
    backgroundColor: theme.v2.colors.card,
  },
  segment: {
    flex: 1,
    minHeight: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.v2.radius.badge,
  },
  segmentSelected: { backgroundColor: theme.v2.colors.background },
  segmentLabel: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  segmentLabelSelected: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
}));
