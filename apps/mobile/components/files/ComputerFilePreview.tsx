import { Stack, useRouter } from "expo-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, RefreshControl, ScrollView, Text as NativeText, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { Image } from "expo-image";
import FileEmpty01Icon from "@hugeicons/core-free-icons/FileEmpty01Icon";

import { EmptyState, Spacer, Text } from "@/components/ui";
import type { MenuItem } from "@/components/ui/menu-items";
import { MoreMenu } from "@/components/ui/MoreMenu";
import { AnalyticsMask } from "@/lib/analytics";
import { fileName, type ComputerFile } from "@/lib/computer-files";
import { withRefreshTap } from "@/lib/haptics";
import { useComputerFilePreview } from "@/lib/queries/use-computer-file-preview";
import { motion } from "@/lib/theme-v2";
import { showToast } from "@/lib/toast";
import { usePullToRefresh } from "@/lib/use-pull-to-refresh";

import { useFileMenu } from "./file-menu";
import { readFailureNotice, unavailableNotice } from "./file-notices";
import { FileNotice } from "./FileNotice";
import { MarkdownFile } from "./MarkdownFile";

export function ComputerFilePreview({ name, file }: { name: string; file: ComputerFile }) {
  const router = useRouter();
  const { theme } = useUnistyles();
  const { place, preview, isPending, failure, refresh } = useComputerFilePreview(file);
  const shown = Boolean(preview);
  const [imageFailed, setImageFailed] = useState(false);
  const pullToRefresh = usePullToRefresh(async () => {
    try {
      await refresh();
      setImageFailed(false);
    } catch (error: unknown) {
      // Without a preview the screen itself says so.
      if (shown) showToast("Could not refresh this file.", "error");
      throw error;
    }
  });
  const [raw, setRaw] = useState(false);

  // A link can name a folder. It has a screen of its own, which takes this one's place.
  const folder = preview?.kind === "folder" && place ? place.path : null;
  useEffect(() => {
    if (folder !== null) router.replace({ pathname: "/file-browser/[...path]", params: { path: folder.split("/") } } as never);
  }, [folder, router]);

  const isMarkdown = preview?.kind === "markdown" && preview.content.trim().length > 0;
  const isThere = preview !== undefined && preview.kind !== "folder" && !(preview.kind === "unavailable" && preview.reason === "missing");
  const homePath = isThere && place?.kind === "home" ? place.path : null;
  const menuFor = useFileMenu();
  const menuItems = useMemo((): MenuItem[] => [
    ...(isMarkdown ? [{
      key: "raw",
      label: raw ? "Show formatted text" : "Show raw text",
      systemImage: raw ? "doc.richtext" as const : "chevron.left.forwardslash.chevron.right" as const,
      onSelect: () => setRaw(!raw),
    }] : []),
    ...(homePath === null ? [] : menuFor({ path: homePath, type: "file" }, {
      // Its path in the home names it from now on, also when it was opened as a project's file.
      onRenamed: (path) => router.setParams({ name: fileName(path), path, projectId: undefined, worktreeId: undefined }),
      onTrashed: () => router.back(),
    })),
  ], [isMarkdown, raw, homePath, menuFor, router]);
  const menu = menuItems.length > 0 ? () => <MoreMenu label="File options" items={menuItems} /> : undefined;

  const refreshControl = (
    <RefreshControl
      testID="file-preview-refresh-control"
      refreshing={pullToRefresh.refreshing}
      onRefresh={withRefreshTap(pullToRefresh.onRefresh)}
      tintColor={theme.v2.appColors.ink}
      colors={[theme.v2.appColors.ink]}
      progressBackgroundColor={theme.v2.appColors.canvas}
    />
  );

  const text = preview?.kind === "text" || preview?.kind === "markdown" ? preview.content : null;
  const isImage = preview?.kind === "image" && !imageFailed;
  // A picture is read by the view that shows it, which only says that it failed.
  const problem = failure ?? (preview?.kind === "image" && imageFailed ? "refused" : null);
  let content: ReactNode = null;
  if (isPending || folder !== null) {
    content = (
      <View style={styles.centered}>
        <ActivityIndicator color={theme.v2.appColors.ink} />
        <Spacer size="md" />
        <Text size="muted" tone="subtle">Loading preview…</Text>
      </View>
    );
  } else if (problem) {
    content = <FileNotice {...readFailureNotice("file", problem)} retrying={pullToRefresh.refreshing} onRetry={pullToRefresh.onRefresh} />;
  } else if (preview?.kind === "unavailable") {
    content = <FileNotice {...unavailableNotice(preview)} />;
  } else if (isImage) {
    content = (
      <>
        <Spacer size="lg" />
        <Image
          transition={motion.duration.fast}
          accessibilityLabel={name}
          source={{
            uri: preview.uri,
            headers: { Authorization: preview.authorization },
            // The address stays the same when the picture is replaced.
            cacheKey: `${preview.uri}#${preview.version}`,
          }}
          contentFit="contain"
          onError={() => setImageFailed(true)}
          style={styles.image}
        />
        <Spacer size="3xl" />
      </>
    );
  } else if (text === "") {
    content = (
      <EmptyState
        icon={FileEmpty01Icon}
        message="this file is currently empty"
        testID="empty-file-state"
        iconTestID="empty-file-icon"
      />
    );
  } else if (text !== null) {
    content = (
      <>
        <Spacer size="lg" />
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <NativeText testID="file-preview-text" selectable style={styles.code}>{text}</NativeText>
        </ScrollView>
        <Spacer size="3xl" />
      </>
    );
  }

  return (
    <AnalyticsMask testID="file-preview-screen" style={styles.screen}>
      <Stack.Screen
        options={{
          headerRight: menu,
          unstable_headerRightItems: menu ? () => [{ type: "custom", element: menu(), hidesSharedBackground: true }] : undefined,
        }}
      />
      {isMarkdown && !raw ? (
        <MarkdownFile file={file} content={preview.content} refreshControl={refreshControl} />
      ) : (
        <ScrollView
          style={styles.viewport}
          contentContainerStyle={[
            styles.content,
            isImage ? styles.imageContent : null,
            text ? styles.textContent : null,
          ]}
          alwaysBounceVertical
          maximumZoomScale={isImage ? 4 : 1}
          minimumZoomScale={1}
          refreshControl={refreshControl}
        >
          {content}
        </ScrollView>
      )}
    </AnalyticsMask>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.appColors.canvas,
  },
  viewport: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
  },
  imageContent: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  image: {
    width: "100%",
    height: 420,
  },
  textContent: {
    paddingHorizontal: 16,
  },
  code: {
    fontFamily: theme.v2.fonts.mono,
    fontSize: 12,
    lineHeight: 18,
    color: theme.v2.appColors.ink,
  },
}));
