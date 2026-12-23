import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { EmptyFolderState } from "@/components/files/EmptyFolderState";
import { readFailureNotice } from "@/components/files/file-notices";
import { FileActionsProvider } from "@/components/files/FileActionsProvider";
import { FileNotice } from "@/components/files/FileNotice";
import { FileResultRow, FileSearchFooter } from "@/components/files/FileSearchList";
import { fileTileRows, type FileTileRowData } from "@/components/files/file-tile-rows";
import { FileTileRow } from "@/components/files/FileTiles";
import { BackTopBar } from "@/components/shell/BackTopBar";
import { TabScreen } from "@/components/shell/TabScreen";
import { FileCreationControls } from "@/components/files/FileCreationControls";
import { FileTileSkeletonGrid, SearchField } from "@/components/shell/Controls";
import { PageList } from "@/components/shell/Page";
import { Spacer } from "@/components/ui";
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
      <FileActionsProvider>
        <FilesScreen />
      </FileActionsProvider>
    </TabScreen>
  );
}

/** What the list shows: what was found, or the tiles of the home. */
type Row = FileMatch | FileTileRowData;

const rowKey = (row: Row) => ("tiles" in row ? row.key : row.path);
const renderRow = ({ item }: { item: Row }) => (
  "tiles" in item ? <FileTileRow folder="" row={item} /> : <FileResultRow match={item} />
);

function FilesScreen() {
  const [query, setQuery] = useState("");
  const folder = useComputerDirectory("");
  const search = useFileSearch(query, folder.entries);
  const tiles = useMemo(
    () => fileTileRows(folder.isPending || folder.isError ? [] : folder.entries),
    [folder.entries, folder.isPending, folder.isError],
  );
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
        data={search.active ? search.results : tiles}
        keyExtractor={rowKey}
        renderItem={renderRow}
        footer={search.active
          ? <FileSearchFooter search={search} retrying={pullToRefresh.refreshing} onRetry={pullToRefresh.onRefresh} />
          : <TopFolderNotice folder={folder} retrying={pullToRefresh.refreshing} onRetry={pullToRefresh.onRefresh} />}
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

/** What there is in place of the home's tiles: placeholders, why they are missing, or that there are none. */
function TopFolderNotice({ folder, retrying, onRetry }: { folder: Folder; retrying: boolean; onRetry: () => void }) {
  const { entries, isPending, failure } = folder;
  if (isPending) return <FileTileSkeletonGrid />;
  if (failure) return <FileNotice {...readFailureNotice("folder", failure)} retrying={retrying} onRetry={onRetry} />;
  return entries.length === 0 ? <EmptyFolderState /> : null;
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
