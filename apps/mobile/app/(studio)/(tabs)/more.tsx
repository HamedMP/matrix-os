import { useRouter } from "expo-router";
import { SectionList, Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MNavBar } from "@/components/m/NavBar";
import { ItemRow } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";
import { MORE_GROUPS } from "@/lib/studio/more-links";

const SECTIONS = MORE_GROUPS.map((group) => ({ title: group.title, data: group.links }));

export default function MoreTab() {
  const router = useRouter();
  return (
    <SectionList
      style={styles.screen}
      contentContainerStyle={styles.content}
      sections={SECTIONS}
      keyExtractor={(link) => link.id}
      ListHeaderComponent={<MNavBar title="More" />}
      renderSectionHeader={({ section }) => (
        <Text accessibilityRole="header" style={styles.groupTitle}>{section.title}</Text>
      )}
      renderItem={({ item }) => (
        <ItemRow
          testID={`more-${item.id}`}
          title={item.label}
          subtitle={item.detail}
          onPress={() => router.push(item.href as never)}
        />
      )}
      stickySectionHeadersEnabled={false}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  content: { paddingHorizontal: mTokens.margin, paddingBottom: theme.v2.space[24] },
  groupTitle: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle, paddingTop: theme.v2.space[16], paddingBottom: theme.v2.space[4] },
}));
