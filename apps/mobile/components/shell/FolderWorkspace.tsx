import { useCallback, useMemo } from "react";
import { FlatList, RefreshControl } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Stack } from "expo-router";

import { EmptyFolderState } from "@/components/files/EmptyFolderState";
import { readFailureNotice } from "@/components/files/file-notices";
import { FileNotice } from "@/components/files/FileNotice";
import { fileTileRows, type FileTileRowData } from "@/components/files/file-tile-rows";
import { FileTileRow } from "@/components/files/FileTiles";
import { Spacer } from "@/components/ui";
import { FileTileSkeletonGrid } from "./Controls";
import { useComputerDirectory } from "@/lib/queries/use-computer-directory";
import { withRefreshTap } from "@/lib/haptics";
import { usePullToRefresh } from "@/lib/use-pull-to-refresh";

export function FolderWorkspace({ segments }: { segments: string[] }) {
  const { theme } = useUnistyles();
  const currentPath = segments.join("/");
  const title = segments.at(-1) ?? "Files";
  const { entries, isPending, isError, failure, refresh } = useComputerDirectory(currentPath);
  const pullToRefresh = usePullToRefresh(refresh);
  const rows = useMemo(() => fileTileRows(isPending || isError ? [] : entries), [entries, isPending, isError]);
  const renderRow = useCallback(
    ({ item }: { item: FileTileRowData }) => <FileTileRow folder={currentPath} row={item} />,
    [currentPath],
  );

  return (
    <>
      <Stack.Screen options={{ title }} />
      <FlatList
        style={styles.screen}
        contentContainerStyle={styles.content}
        data={rows}
        renderItem={renderRow}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical
        refreshControl={(
          <RefreshControl
            testID="file-browser-refresh-control"
            refreshing={pullToRefresh.refreshing}
            onRefresh={withRefreshTap(pullToRefresh.onRefresh)}
            tintColor={theme.v2.appColors.ink}
            colors={[theme.v2.appColors.ink]}
            progressBackgroundColor={theme.v2.appColors.canvas}
          />
        )}
        ListHeaderComponent={<Spacer size="lg" />}
        ListFooterComponentStyle={styles.footer}
        ListFooterComponent={(
          <>
            {isPending ? <FileTileSkeletonGrid /> : null}
            {failure ? (
              <FileNotice
                {...readFailureNotice("folder", failure)}
                retrying={pullToRefresh.refreshing}
                onRetry={failure === "missing" ? undefined : pullToRefresh.onRefresh}
              />
            ) : null}
            {!isPending && !isError && entries.length === 0 ? <EmptyFolderState /> : null}
            <Spacer size="3xl" />
          </>
        )}
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.appColors.canvas,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: 20,
  },
  footer: {
    flexGrow: 1,
  },
}));
