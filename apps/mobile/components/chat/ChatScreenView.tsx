import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { View } from "react-native";

import { BackIcon, MoreIcon, NewChatIcon, SidePanelIcon, TopBar, TopBarButton } from "@/components/ui";
import type { ReactNode } from "react";
import type { TranscriptMessage } from "@/lib/canonical-chat-transcript";
import { useKeyboardVisible } from "@/lib/use-keyboard-visible";

import { ChatHome } from "./ChatHome";
import { ChatMessagesSkeleton, ChatUnavailable } from "./ChatLoadState";
import type { ChatLoadState } from "./chat-screen-state";
import { Composer, type ComposerProps } from "./Composer";
import { chatHomeExit } from "./message-motion";
import { MessageList, type MessageListProps } from "./MessageList";
import { MessageBranchActionsProvider, type MessageBranchActions } from "./message-branch-actions";
import { UnsentMessageActionsProvider, type UnsentMessageActions } from "./unsent-message-actions";

type RenderMessageList = (slots?: Pick<MessageListProps, "renderAfterMessage" | "earlier" | "footer">) => ReactNode;

export interface ChatScreenViewProps
  extends Pick<MessageListProps, "chatId" | "renderRequest" | "renderResults" | "renderComputerPhoto"> {
  /** "New chat", or the open chat's title. */
  title: string;
  onOpenSidePanel: () => void;
  /**
   * Given, the top bar goes back with it in place of opening the side panel,
   * as on a chat opened from a project.
   */
  onBack?: () => void;
  /** Starts a new chat. Offered only while a chat is open. */
  onNewChat?: () => void;
  /** Nothing has been said yet: the greeting and suggestions take the messages' place. */
  showHome: boolean;
  suggestions: readonly string[];
  onSuggestionPress: (suggestion: string) => void;
  /** Newest first. */
  messages: TranscriptMessage[];
  /** For an open chat: its messages are loading, could not be read, or are there. Ready when left out. */
  chatState?: ChatLoadState;
  /** Reads the chat again after it could not be read; the loading state shows meanwhile. */
  onReloadChat?: () => void;
  /** What a message that was not sent offers. Nothing is offered when left out. */
  unsentActions?: UnsentMessageActions | null;
  /** M5.7: Fork from here / Rewind to here on a message's long press. Nothing is added when left out. */
  branchActions?: MessageBranchActions | null;
  /** M5.9: opens the chat's Memory sheet. No button when left out. */
  onOpenMemory?: () => void;
  /** Optionally composes the ready message list with screen-owned timeline content. */
  renderThread?: (renderMessageList: RenderMessageList) => ReactNode;
  composer: Omit<ComposerProps, "keyboardOpen">;
}

const BACK_ICON_SIZE = 22;

/** The whole chat screen, drawn from what it is given. It sits above the tab bar. */
export function ChatScreenView({
  title,
  onOpenSidePanel,
  onBack,
  onNewChat,
  showHome,
  suggestions,
  onSuggestionPress,
  messages,
  chatId,
  renderRequest,
  renderResults,
  renderComputerPhoto,
  chatState = "ready",
  onReloadChat,
  unsentActions = null,
  branchActions = null,
  onOpenMemory,
  composer,
  renderThread,
}: ChatScreenViewProps) {
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardVisible();
  const renderMessageList: RenderMessageList = (slots = {}) => (
    <MessageList {...slots} messages={messages} chatId={chatId} renderRequest={renderRequest}
      renderResults={renderResults} renderComputerPhoto={renderComputerPhoto} />
  );

  return (
    // The keyboard is drawn over the screen on both platforms (Android does not
    // shrink the window for it, as the app is edge to edge), so the screen
    // makes room for it, and its bottom edge rises with the keyboard frame by
    // frame. The screen starts at the top of the window and ends at the tab
    // bar, so the keyboard's overlap with it needs no offset: the part of the
    // keyboard that covers the tab bar is already outside this view.
    <KeyboardAvoidingView style={[styles.screen, { paddingTop: insets.top }]} behavior="padding">
      <TopBar
        title={title}
        leading={onBack ? (
          <TopBarButton icon={BackIcon} iconSize={BACK_ICON_SIZE} accessibilityLabel="Back" onPress={onBack} />
        ) : (
          <TopBarButton
            icon={SidePanelIcon}
            accessibilityLabel="Open chats and projects"
            onPress={onOpenSidePanel}
          />
        )}
        trailing={onOpenMemory && onNewChat ? (
          <View style={styles.trailing}>
            <TopBarButton icon={MoreIcon} accessibilityLabel="Chat memory" onPress={onOpenMemory} />
            <TopBarButton icon={NewChatIcon} accessibilityLabel="New chat" onPress={onNewChat} />
          </View>
        ) : onNewChat ? (
          <TopBarButton icon={NewChatIcon} accessibilityLabel="New chat" onPress={onNewChat} />
        ) : onOpenMemory ? (
          <TopBarButton icon={MoreIcon} accessibilityLabel="Chat memory" onPress={onOpenMemory} />
        ) : null}
      />
      {showHome ? (
        <Animated.View testID="chat-home-frame" style={styles.home} exiting={chatHomeExit}>
          <ChatHome suggestions={suggestions} onSuggestionPress={onSuggestionPress} />
        </Animated.View>
      ) : chatState === "loading" ? (
        <ChatMessagesSkeleton />
      ) : chatState === "failed" ? (
        <ChatUnavailable onRetry={onReloadChat} />
      ) : (
        <UnsentMessageActionsProvider value={unsentActions}>
          <MessageBranchActionsProvider value={branchActions}>
            {renderThread ? renderThread(renderMessageList) : renderMessageList()}
          </MessageBranchActionsProvider>
        </UnsentMessageActionsProvider>
      )}
      <Composer {...composer} keyboardOpen={keyboardOpen} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.colors.background,
  },
  home: {
    flex: 1,
  },
  trailing: {
    flexDirection: "row",
  },
}));
