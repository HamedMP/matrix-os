import { resolveChatMessageLink } from "@matrix-os/contracts";
import { useMemo, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { ChatContextMenu } from "@/components/ChatContextMenu";
import type { TranscriptMessage } from "@/lib/canonical-chat-transcript";
import { MAX_MESSAGE_ATTACHMENTS, type TranscriptAttachment } from "@/lib/chat-attachments";
import { renderChatMarkdown } from "@/lib/chat-markdown";
import { isImagePath } from "@/lib/requests/files";
import { useStreamedTextReveal } from "@/lib/streamed-text-reveal";

import { useMessageFiles } from "./chat-files";
import { chatMarkdownTheme } from "./chat-markdown-theme";
import { MessageAttachments, type MessageAttachmentsProps } from "./MessageAttachments";
import { StepsBlock } from "./StepsBlock";
import { MermaidDiagram } from "./MermaidDiagram";
import { ReplyActions } from "./ReplyActions";

export interface AssistantMessageProps extends Pick<MessageAttachmentsProps, "renderComputerPhoto"> {
  message: TranscriptMessage;
  /** The chat the text's long-press menu offers to copy the ID of. */
  chatId?: string | null;
  /** What belongs under the reply, such as its result cards. */
  results?: ReactNode;
  onTextLayout?: () => void;
}

/**
 * A reply: its text across the full width, then what it made, such as a
 * generated picture, then its steps, then its results,
 * and, once the turn it closes has finished, its actions.
 */
export function AssistantMessage({ message, chatId, results, renderComputerPhoto, onTextLayout }: AssistantMessageProps) {
  const { theme } = useUnistyles();
  // While the reply streams, show it at a steady pace with each new chunk
  // fading in, rather than in the uneven bursts the network delivers.
  const reveal = useStreamedTextReveal(message.text, message.isRunning);
  const files = useMessageFiles(message.id);
  // Re-parses on every text change, which is exactly what a growing streamed
  // string needs -- markdown applies as the text arrives, not once at the end.
  const { markdownNodes, attachments } = useMemo(() => {
    const markdownTheme = chatMarkdownTheme(theme.v2);
    const photos: TranscriptAttachment[] = [];
    const collectImage = (source: string, alt: string) => {
      const target = resolveChatMessageLink(source);
      if (target?.kind !== "file" || !isImagePath(target.path)) return false;
      const isSameImage = (attachment: TranscriptAttachment) => attachment.kind === "image" && attachment.path === target.path;
      if (message.attachments?.some(isSameImage) || photos.some(isSameImage)) return true;
      if (photos.length >= MAX_MESSAGE_ATTACHMENTS) return false;
      const label = alt.trim() || target.path.split("/").at(-1) || "Image";
      photos.push({ id: `markdown-image:${target.path}`, path: target.path, label, kind: "image" });
      return true;
    };
    const markdownNodes = renderChatMarkdown(
      reveal.text,
      markdownTheme,
      reveal.fades,
      (source, key) => <MermaidDiagram key={key} source={source} theme={markdownTheme} />,
      renderComputerPhoto ? collectImage : undefined,
      files,
    );
    return { markdownNodes, attachments: [...photos, ...(message.attachments ?? [])] };
  }, [reveal.text, reveal.fades, theme, renderComputerPhoto, message.attachments, files]);
  const hasText = Boolean(message.text && markdownNodes.length);

  return (
    <View testID="assistant-message" style={styles.message}>
      {hasText ? (
        // A long press lifts the text alone, not the steps and results under
        // it. The text is offered once the reply has finished.
        <ChatContextMenu
          chatId={chatId}
          messageText={message.isRunning ? null : message.text}
          cornerRadius={theme.v2.radius.card}
          inset={theme.v2.space[10]}
          backgroundColor={theme.v2.colors.background}
        >
          <Pressable accessible={false} testID="assistant-text" style={styles.text} onLayout={onTextLayout}>{markdownNodes}</Pressable>
        </ChatContextMenu>
      ) : null}
      {attachments.length ? (
        <MessageAttachments
          attachments={attachments}
          renderComputerPhoto={renderComputerPhoto}
          variant="reply"
          onLayout={hasText ? undefined : onTextLayout}
        />
      ) : null}
      <StepsBlock message={message} />
      {results}
      {message.endsTurn && !message.isRunning && message.text.trim() ? (
        <ReplyActions text={message.text.trim()} createdAt={message.createdAt} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  message: {
    alignSelf: "stretch",
    gap: theme.v2.space[14],
  },
  text: {
    gap: theme.v2.space[2],
  },
}));
