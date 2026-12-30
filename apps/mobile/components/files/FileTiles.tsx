import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import { useRouter } from "expo-router";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { ItemContextMenu } from "@/components/ItemContextMenu";
import { GRID_TILE_RADIUS, GridTile, GridTileSlot } from "@/components/shell/Controls";
import { SettleIn, Spacer } from "@/components/ui";
import { computerFileRoute } from "@/lib/computer-files";
import type { FileEntry } from "@/lib/requests";

import { useFileMenu } from "./file-menu";
import type { FileTileRowData } from "./file-tile-rows";

// The rows a phone shows at first settle in; those reached by scrolling are just there.
const SETTLING_ROWS = 8;

/** One row of the tiles in `folder`, which is "" for the home itself. */
export function FileTileRow({ folder, row }: { folder: string; row: FileTileRowData }) {
  const tiles = (
    <>
      <View style={styles.row}>
        {row.tiles.map((entry) => <FileTile key={entry.name} folder={folder} entry={entry} />)}
      </View>
      <Spacer size="md" />
    </>
  );
  return row.index < SETTLING_ROWS ? <SettleIn>{tiles}</SettleIn> : tiles;
}

function FileTile({ folder, entry: { name, type, created } }: { folder: string; entry: FileEntry }) {
  const router = useRouter();
  const menuFor = useFileMenu();
  const path = folder ? `${folder}/${name}` : name;
  const isFolder = type === "directory";
  const folderRoute = folder
    ? { pathname: "/file-browser/[...path]", params: { path: path.split("/") } }
    : { pathname: "/file-browser", params: { folder: name } };

  return (
    <GridTileSlot>
      <ItemContextMenu title={name} actions={menuFor({ path, type, created })} cornerRadius={GRID_TILE_RADIUS}>
        <GridTile
          fill
          label={name}
          icon={isFolder ? Folder01Icon : File01Icon}
          accessibilityLabel={`Open ${name} ${isFolder ? "folder" : "file"}`}
          onPress={() => router.push((isFolder ? folderRoute : computerFileRoute({ path })) as never)}
        />
      </ItemContextMenu>
    </GridTileSlot>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    columnGap: 10,
  },
});
