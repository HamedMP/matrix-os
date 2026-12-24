import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useRouter } from "expo-router";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";

import { EmptyFolderState } from "@/components/files/EmptyFolderState";
import { readFailureNotice } from "@/components/files/file-notices";
import { FileNotice } from "@/components/files/FileNotice";
import { FileResultRow, FileSearchFooter } from "@/components/files/FileSearchList";
import { BackTopBar } from "@/components/shell/BackTopBar";
import { TabScreen } from "@/components/shell/TabScreen";
import { FileCreationControls } from "@/components/files/FileCreationControls";
import {
  FileTileSkeletonGrid,
  GridTile,
  GridTileGrid,
  SearchField,
} from "@/components/shell/Controls";
import { PageList } from "@/components/shell/Page";
import { SettleIn, Spacer } from "@/components/ui";
import { useComputerDirectory } from "@/lib/queries/use-computer-directory";
import { useFileSearch } from "@/lib/queries/use-file-search";
import type { FileMatch } from "@/lib/requests/file-search";
import { usePullToRefresh } from "@/lib/use-pull-to-refresh";

type Folder = ReturnType<typeof useComputerDirectory>;
type Search = ReturnType<typeof useFileSearch>;

export default function FilesRoute() {
  return (
    <TabScreen>
      <BackTopBar fallbackHref="/apps" />
      <FilesScreen />
    </TabScreen>
  );
}

const matchKey = ({ path }: FileMatch) => path;
const renderMatch = ({ item }: { item: FileMatch }) => <FileResultRow match={item} />;

function FilesScreen() {
  const [query, setQuery] = useState("");
  const folder = useComputerDirectory("");
  const search = useFileSearch(query, folder.entries);
  const pullToRefresh = usePullToRefresh(async () => {
    await Promise.all([folder.refresh(), search.refresh()]);
  });

  return (
    <View style={styles.screen}>
      <PageList
        title="Files"
        subtitle={`Everything on ${folder.computer?.handle ?? "your computer"}`}
        refreshing={pullToRefresh.refreshing}
        onRefresh={pullToRefresh.onRefresh}
        header={(
          <>
            <SearchField placeholder="Search files" autoCorrect={false} value={query} onChangeText={setQuery} />
            <Spacer size="2xl" />
            <View testID="files-section-heading" style={styles.sectionHeading}>
              <Text style={styles.sectionTitle}>{search.active ? "Results" : "Items"}</Text>
              <Text accessibilityLiveRegion="polite" style={styles.sectionMeta}>
                {search.active ? searchMeta(search) : folderMeta(folder)}
              </Text>
            </View>
            <Spacer size="md" />
          </>
        )}
        data={search.results}
        keyExtractor={matchKey}
        renderItem={renderMatch}
        footer={search.active
          ? <FileSearchFooter search={search} retrying={pullToRefresh.refreshing} onRetry={pullToRefresh.onRefresh} />
          : <TopFolder folder={folder} retrying={pullToRefresh.refreshing} onRetry={pullToRefresh.onRefresh} />}
      />
      <FileCreationControls currentPath="" />
    </View>
  );
}

function folderMeta({ isPending, isError, entries }: Folder): string {
  if (isPending) return "Loading…";
  if (isError) return "Unavailable";
  return `${entries.length} ${entries.length === 1 ? "item" : "items"}`;
}

function searchMeta({ isSearching, isError, results, cutShort }: Search): string {
  if (isSearching) return "Searching…";
  if (isError && results.length === 0) return "Unavailable";
  if (cutShort === "time" && results.length === 0) return "Incomplete";
  return `${results.length}${cutShort ? "+" : ""} ${results.length === 1 && !cutShort ? "result" : "results"}`;
}

/** What is in the home itself, shown while nothing is searched for. */
function TopFolder({ folder, retrying, onRetry }: { folder: Folder; retrying: boolean; onRetry: () => void }) {
  const router = useRouter();
  const { entries, isPending, failure } = folder;
  if (isPending) return <FileTileSkeletonGrid />;
  if (failure) return <FileNotice {...readFailureNotice("folder", failure)} retrying={retrying} onRetry={onRetry} />;
  if (entries.length === 0) return <EmptyFolderState />;
  return (
    <SettleIn>
      <GridTileGrid>
        {entries.map((entry) => (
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
}));
