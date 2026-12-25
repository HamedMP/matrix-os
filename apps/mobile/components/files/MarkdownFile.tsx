import { useRouter } from "expo-router";
import { useMemo, type ReactElement, type ReactNode } from "react";
import { FlatList, type RefreshControlProps } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { chatMarkdownTheme } from "@/components/chat/chat-markdown-theme";
import { MermaidDiagram } from "@/components/chat/MermaidDiagram";
import { renderChatMarkdown } from "@/lib/chat-markdown";
import { computerFileRoute, isDocumentFileCode, resolveDocumentLink, type ComputerFile } from "@/lib/computer-files";

export interface MarkdownFileProps {
  /** Where the text is, which is where its relative links start. */
  file: ComputerFile;
  content: string;
  refreshControl: ReactElement<RefreshControlProps>;
}

const renderBlock = ({ item }: { item: ReactNode }) => <>{item}</>;

/** A Markdown file as a reply in a chat would show it. A long one is drawn as it is scrolled. */
export function MarkdownFile({ file, content, refreshControl }: MarkdownFileProps) {
  const router = useRouter();
  const { theme } = useUnistyles();
  const { path, projectId, worktreeId } = file;
  const blocks = useMemo(() => {
    const document = { path, projectId, worktreeId };
    const markdownTheme = chatMarkdownTheme(theme.v2);
    return renderChatMarkdown(
      content,
      markdownTheme,
      [],
      (source, key) => <MermaidDiagram key={key} source={source} theme={markdownTheme} />,
      undefined,
      {
        isLink: (target) => resolveDocumentLink(target, document) !== null,
        isCode: isDocumentFileCode,
        open: (target) => {
          const linked = resolveDocumentLink(target, document);
          if (linked) router.push(computerFileRoute(linked) as never);
        },
      },
    );
  }, [content, path, projectId, worktreeId, router, theme]);

  return (
    <FlatList
      testID="file-preview-markdown"
      data={blocks}
      renderItem={renderBlock}
      keyExtractor={(_block, index) => String(index)}
      alwaysBounceVertical
      refreshControl={refreshControl}
      style={styles.viewport}
      contentContainerStyle={styles.content}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  viewport: {
    flex: 1,
  },
  content: {
    gap: theme.v2.space[2],
    paddingHorizontal: theme.v2.space[16],
    paddingTop: theme.v2.space[16],
    paddingBottom: 2 * theme.v2.space[24],
  },
}));
