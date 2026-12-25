import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRouter } from "expo-router";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";

import { EmptyFolderState } from "@/components/files/EmptyFolderState";
import { readFailureNotice } from "@/components/files/file-notices";
import { FileNotice } from "@/components/files/FileNotice";
import { BackTopBar } from "@/components/shell/BackTopBar";
import { TabScreen } from "@/components/shell/TabScreen";
import { FileCreationControls } from "@/components/files/FileCreationControls";
import {
  FileTileSkeletonGrid,
  GridTile,
  GridTileGrid,
  SearchField,
} from "@/components/shell/Controls";
import { Page } from "@/components/shell/Page";
import { SettleIn, Spacer } from "@/components/ui";
import { useComputerDirectory } from "@/lib/queries/use-computer-directory";
import { usePullToRefresh } from "@/lib/use-pull-to-refresh";

export default function FilesRoute() {
  return (
    <TabScreen>
      <BackTopBar fallbackHref="/apps" />
      <FilesScreen />
    </TabScreen>
  );
}

function FilesScreen() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const { computer, entries, isPending, isError, failure, refresh } = useComputerDirectory("");
  const pullToRefresh = usePullToRefresh(refresh);
  const visibleEntries = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    if (!normalizedQuery) return entries;
    return entries.filter((entry) => entry.name.toLocaleLowerCase().includes(normalizedQuery));
  }, [entries, query]);
  const sectionMeta = isPending
    ? "Loading…"
    : isError
      ? "Unavailable"
      : `${visibleEntries.length} ${visibleEntries.length === 1 ? "item" : "items"}`;

  return (
    <View style={styles.screen}>
      <Page
        title="Files"
        subtitle={`Everything on ${computer?.handle ?? "your computer"}`}
        refreshing={pullToRefresh.refreshing}
        onRefresh={pullToRefresh.onRefresh}
      >
        <SearchField placeholder="Search files" value={query} onChangeText={setQuery} />
        <Spacer size="2xl" />
        <View testID="files-section-heading" style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>Items</Text>
          <Text style={styles.sectionMeta}>{sectionMeta}</Text>
        </View>
        <Spacer size="md" />
        {isPending ? <FileTileSkeletonGrid /> : null}
        {failure ? (
          <FileNotice {...readFailureNotice("folder", failure)} retrying={pullToRefresh.refreshing} onRetry={pullToRefresh.onRefresh} />
        ) : null}
        {!isPending && !isError && entries.length === 0 ? <EmptyFolderState /> : null}
        {!isPending && !isError && entries.length > 0 && visibleEntries.length === 0 ? (
          <Text style={styles.statusText}>No files match “{query.trim()}”.</Text>
        ) : null}
        {!isPending && !isError && visibleEntries.length > 0 ? (
          <SettleIn>
            <GridTileGrid>
              {visibleEntries.map((entry) => (
                <GridTile
                  key={entry.name}
                  label={entry.name}
                  icon={entry.type === "directory" ? Folder01Icon : File01Icon}
                  accessibilityLabel={entry.type === "directory"
                    ? `Open ${entry.name} folder`
                    : `Open ${entry.name} file`}
                  onPress={entry.type === "directory"
                    ? () => router.push({
                      pathname: "/file-browser",
                      params: { folder: entry.name },
                    } as never)
                    : () => router.push({
                      pathname: "/file-browser/file",
                      params: { name: entry.name, path: entry.name },
                    } as never)}
                />
              ))}
            </GridTileGrid>
          </SettleIn>
        ) : null}
      </Page>
      <FileCreationControls currentPath="" />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
  },
  sectionHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    fontFamily: theme.v2.fonts.semibold,
    fontSize: 14,
    color: theme.v2.appColors.ink,
  },
  sectionMeta: {
    fontFamily: theme.v2.fonts.body,
    fontSize: 12,
    color: theme.v2.appColors.muted,
  },
  statusText: {
    fontFamily: theme.v2.fonts.body,
    fontSize: 14,
    color: theme.v2.appColors.muted,
  },
}));
