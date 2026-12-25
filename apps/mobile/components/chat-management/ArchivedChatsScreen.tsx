import type { CanonicalChatRecord } from "@matrix-os/contracts";
import ArchiveRestoreIcon from "@hugeicons/core-free-icons/ArchiveRestoreIcon";
import Delete02Icon from "@hugeicons/core-free-icons/Delete02Icon";
import { Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { ChatContextMenu } from "@/components/ChatContextMenu";
import { SearchField } from "@/components/shell/Controls";
import { SidePanelSkeletonRows } from "@/components/shell/SidePanelRows";
import { TabScreen } from "@/components/shell/TabScreen";
import {
  ArchiveIcon,
  BackIcon,
  Button,
  ChatIcon,
  EmptyState,
  IconTile,
  ItemRow,
  TopBar,
  TopBarButton,
  listItemExit,
  listItemLayout,
} from "@/components/ui";
import { withRefreshTap } from "@/lib/haptics";
import { formatUpdated } from "@/lib/relative-time";

import { useManageChatMenu, type ManageChoice } from "./manage-menu";

const BACK_ICON_SIZE = 22;
const ACTION_ICONS: Partial<Record<ManageChoice, typeof ArchiveRestoreIcon>> = { restore: ArchiveRestoreIcon, delete: Delete02Icon };

export interface ArchivedChatsScreenProps {
  /** "error": the first page could not be read. */
  state: "loading" | "error" | "ready";
  chats: readonly CanonicalChatRecord[];
  searchText: string;
  onChangeSearchText: (text: string) => void;
  /** The search `chats` answers; empty while every archived chat is listed. */
  query: string;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onBack: () => void;
}

/** The archived chats, opened from the side panel: find one, put it back, or delete it for good. */
export function ArchivedChatsScreen({ searchText, onChangeSearchText, onBack, ...list }: ArchivedChatsScreenProps) {
  return (
    <TabScreen testID="archived-chats-screen">
      <TopBar leading={<TopBarButton icon={BackIcon} iconSize={BACK_ICON_SIZE} accessibilityLabel="Back" onPress={onBack} />} />
      <View style={styles.body}>
        <View style={styles.heading}>
          <Text accessibilityRole="header" style={styles.title}>Archived chats</Text>
          <Text style={styles.hint}>Restore a chat to put it back where it was.</Text>
        </View>
        <SearchField placeholder="Search archived chats" value={searchText} onChangeText={onChangeSearchText} />
        <ArchivedChatList {...list} />
      </View>
    </TabScreen>
  );
}

type ArchivedChatListProps = Omit<ArchivedChatsScreenProps, "searchText" | "onChangeSearchText" | "onBack">;

function ArchivedChatList(props: ArchivedChatListProps) {
  const { state, chats, hasMore, loadingMore, loadMoreFailed, refreshing, onRefresh, onLoadMore } = props;
  const ready = state === "ready";

  return (
    <Animated.FlatList
      testID="archived-chats"
      style={styles.fill}
      contentContainerStyle={styles.list}
      data={ready ? chats : []}
      keyExtractor={chatKey}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshing={refreshing}
      onRefresh={withRefreshTap(onRefresh)}
      onEndReached={ready && hasMore && !loadingMore && !loadMoreFailed ? onLoadMore : undefined}
      onEndReachedThreshold={0.5}
      itemLayoutAnimation={listItemLayout}
      renderItem={renderArchivedChat}
      ListEmptyComponent={<ListPlaceholder {...props} />}
      ListFooterComponent={ready ? <ListFooter {...props} /> : undefined}
    />
  );
}

const chatKey = (record: CanonicalChatRecord) => record.chat.id;

function renderArchivedChat({ item }: { item: CanonicalChatRecord }) {
  return (
    <Animated.View exiting={listItemExit}>
      <ArchivedChatRow record={item} />
    </Animated.View>
  );
}

/** What stands in for the rows. */
function ListPlaceholder({ state, query, hasMore, onRetry }: ArchivedChatListProps) {
  if (state === "loading") return <SidePanelSkeletonRows />;
  if (state === "error") return <Notice text="Archived chats could not be loaded." onRetry={onRetry} />;
  // A page can come back empty while the server still has more: the footer offers them.
  if (hasMore) return null;
  if (query) return <Text style={styles.noticeText}>No archived chats match your search.</Text>;
  return (
    <View style={styles.fill}>
      <EmptyState icon={ArchiveIcon} message="No archived chats" />
    </View>
  );
}

function ListFooter({ hasMore, loadingMore, loadMoreFailed, onLoadMore }: ArchivedChatListProps) {
  if (loadingMore) return <SidePanelSkeletonRows />;
  if (loadMoreFailed) return <Notice text="More archived chats could not be loaded." onRetry={onLoadMore} />;
  if (!hasMore) return null;
  return (
    <View style={styles.notice}>
      <Button variant="text" label="Load more chats" onPress={onLoadMore} />
    </View>
  );
}

/**
 * An archived chat, with a button for each thing that can be done with it. The
 * buttons sit beside what the long press lifts, so each keeps its own touch.
 */
function ArchivedChatRow({ record }: { record: CanonicalChatRecord }) {
  const { theme } = useUnistyles();
  const menu = useManageChatMenu()(record);
  const title = record.chat.title.trim() || "New chat";
  const archived = formatUpdated(record.chat.archivedAt, new Date(), "Archived");

  return (
    <View testID={`archived-chat-${record.chat.id}`} style={styles.row}>
      <View style={styles.rowText}>
        <ChatContextMenu
          chatId={record.chat.id}
          manage={menu}
          backgroundColor={theme.v2.colors.background}
          cornerRadius={theme.v2.radius.card}
        >
          <ItemRow
            title={title}
            subtitle={archived}
            leading={<IconTile icon={ChatIcon} size={40} shape="circle" tone="subtle" />}
            accessibilityLabel={[title, archived].filter(Boolean).join(", ")}
          />
        </ChatContextMenu>
      </View>
      {menu?.actions.map((action) => {
        const icon = ACTION_ICONS[action.key as ManageChoice];
        return icon ? (
          <TopBarButton
            key={action.key}
            icon={icon}
            accessibilityLabel={`${action.label} ${title}`}
            disabled={action.disabled}
            onPress={action.onSelect}
          />
        ) : null;
      })}
    </View>
  );
}

function Notice({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <View style={styles.notice}>
      <Text accessibilityRole="alert" style={styles.noticeText}>{text}</Text>
      <Button variant="text" label="Try again" onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: {
    flex: 1,
    gap: theme.v2.space[16],
    paddingTop: theme.v2.space[6],
    paddingHorizontal: theme.v2.space[20],
  },
  heading: {
    gap: theme.v2.space[4],
  },
  title: {
    ...theme.v2.text.title,
    color: theme.v2.colors.textDefault,
  },
  hint: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
  },
  fill: {
    flex: 1,
  },
  // Grows to the screen's height so the empty state has room to centre itself.
  list: {
    flexGrow: 1,
    paddingBottom: theme.v2.space[20],
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  notice: {
    alignItems: "center",
    gap: theme.v2.space[4],
  },
  noticeText: {
    ...theme.v2.text.label,
    color: theme.v2.colors.textSubtle,
    textAlign: "center",
  },
}));
