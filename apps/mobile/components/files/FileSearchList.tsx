import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import { useRouter } from "expo-router";
import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { ItemContextMenu } from "@/components/ItemContextMenu";
import { SidePanelSkeletonRows } from "@/components/shell/SidePanelRows";
import { Button, IconTile, ItemRow } from "@/components/ui";
import { computerFileRoute } from "@/lib/computer-files";
import type { useFileSearch } from "@/lib/queries/use-file-search";
import { FILE_SEARCH_MAX_LIMIT, type FileMatch } from "@/lib/requests/file-search";

import { useFileMenu } from "./file-menu";
import { FileNotice } from "./FileNotice";

type FileSearch = ReturnType<typeof useFileSearch>;

/** A file or folder that was found, with the folder it is in. */
export function FileResultRow({ match }: { match: FileMatch }) {
  const router = useRouter();
  const { theme } = useUnistyles();
  const menuFor = useFileMenu();
  const { path, name, type } = match;
  const isFolder = type === "directory";
  const place = path.split("/").slice(0, -1).join("/") || "Files";

  return (
    <ItemContextMenu
      title={name}
      actions={menuFor({ path, type })}
      cornerRadius={theme.v2.radius.card}
      backgroundColor={theme.v2.appColors.canvas}
    >
      <ItemRow
        testID="file-result"
        title={name}
        subtitle={place}
        subtitleEllipsizeMode="middle"
        leading={<IconTile icon={isFolder ? Folder01Icon : File01Icon} size={40} shape="rounded" />}
        accessibilityLabel={`Open ${name} ${isFolder ? "folder" : "file"} in ${place}`}
        onPress={() => router.push((isFolder
          ? { pathname: "/file-browser/[...path]", params: { path: path.split("/") } }
          : computerFileRoute({ path })) as never)}
      />
    </ItemContextMenu>
  );
}

/** What follows the results: that there is nothing, that more is on its way, or how to get it. */
export function FileSearchFooter({ search, retrying, onRetry }: { search: FileSearch; retrying: boolean; onRetry: () => void }) {
  const { query, results, isSearching, isError, cutShort, canShowMore, isLoadingMore, showMore } = search;
  if (isSearching) return <SidePanelSkeletonRows />;
  if (isError) {
    return (
      <FileNotice
        message="Other folders could not be searched."
        detail="Check your connection and try again."
        retrying={retrying}
        onRetry={onRetry}
      />
    );
  }
  return (
    <View style={styles.footer}>
      {results.length === 0 && cutShort !== "time" ? <Text style={styles.note}>No files match “{query}”.</Text> : null}
      {canShowMore ? (
        <Button variant="text" label="Show more results" loading={isLoadingMore} onPress={() => void showMore()} />
      ) : null}
      {cutShort === "limit" && !canShowMore ? (
        <Text style={styles.note}>Only the first {FILE_SEARCH_MAX_LIMIT} are shown. Type more of the name to find the rest.</Text>
      ) : null}
      {cutShort === "time" ? (
        <>
          <Text style={styles.note}>The search took too long and stopped early. Some files may be missing.</Text>
          <Button variant="text" label="Search again" loading={retrying} onPress={onRetry} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  footer: {
    gap: theme.v2.space[8],
    paddingTop: theme.v2.space[8],
  },
  note: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
  },
}));
