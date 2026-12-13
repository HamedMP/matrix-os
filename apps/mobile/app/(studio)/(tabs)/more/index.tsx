import { useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import CalendarClockIcon from "@hugeicons/core-free-icons/CalendarClockIcon";
import GlobeIcon from "@hugeicons/core-free-icons/GlobeIcon";
import WorkflowCircle04Icon from "@hugeicons/core-free-icons/WorkflowCircle04Icon";
import type { MoreLinkId } from "@matrix-os/contracts/mobile";

import { MNavBar } from "@/components/m/NavBar";
import { SettingsCard, SettingsLinkRow, SettingsSectionTitle } from "@/components/studio-settings/SettingsChrome";
import { AppsTabIcon, ChatsTabIcon, FolderIcon, SettingsTabIcon, SharedIcon, SkillIcon, type IconData } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import { MORE_GROUPS } from "@/lib/studio/more-links";

const ROW_ICONS: Record<MoreLinkId, IconData> = {
  agents: WorkflowCircle04Icon,
  schedules: CalendarClockIcon,
  shared: SharedIcon,
  browser: GlobeIcon,
  store: SkillIcon,
  files: FolderIcon,
  apps: AppsTabIcon,
  chats: ChatsTabIcon,
  settings: SettingsTabIcon,
};

export default function MoreTab() {
  const router = useRouter();
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <MNavBar title="More" subtitle="Everything that isn't a tab" />
      <View style={styles.groups}>
        {MORE_GROUPS.map((group) => (
          <View key={group.title} style={styles.group}>
            {group.title ? <SettingsSectionTitle>{group.title}</SettingsSectionTitle> : null}
            <SettingsCard>
              {group.links.map((item) => (
                <SettingsLinkRow
                  key={item.id}
                  testID={`more-${item.id}`}
                  label={item.label}
                  icon={ROW_ICONS[item.id]}
                  detail={item.detail}
                  onPress={() => router.push(item.href as never)}
                />
              ))}
            </SettingsCard>
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  content: { paddingBottom: theme.v2.space[24] },
  groups: { gap: theme.v2.space[24], paddingHorizontal: mTokens.margin },
  group: { gap: theme.v2.space[16] },
}));
