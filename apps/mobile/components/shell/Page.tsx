import type { ReactElement, ReactNode } from "react";
import { FlatList, RefreshControl, ScrollView, Text, View, type ListRenderItem } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";

import { Spacer } from "@/components/ui";
import { withRefreshTap } from "@/lib/haptics";

interface PageProps {
  /** Left out where a navigator header already names the screen. */
  title?: string;
  subtitle?: string;
  children: ReactNode;
  scroll?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
}

export function Page({
  title,
  subtitle,
  children,
  scroll = true,
  refreshing = false,
  onRefresh,
}: PageProps) {
  const refreshControl = usePageRefreshControl(refreshing, onRefresh);
  const content = (
    <View testID="page-content" style={styles.content}>
      <PageHeading title={title} subtitle={subtitle} />
      {children}
      <Spacer size="3xl" />
    </View>
  );

  return (
    <View style={styles.screen}>
      {scroll ? (
        <ScrollView
          alwaysBounceVertical={Boolean(onRefresh)}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          refreshControl={refreshControl}
        >
          {content}
        </ScrollView>
      ) : content}
    </View>
  );
}

interface PageListProps<Item> extends Pick<PageProps, "title" | "subtitle" | "refreshing" | "onRefresh"> {
  /** Between the title and the rows. */
  header: ReactNode;
  data: readonly Item[];
  keyExtractor: (item: Item) => string;
  renderItem: ListRenderItem<Item>;
  /** Below the rows, with the rest of the screen's height to itself. */
  footer: ReactElement;
}

/** A page whose rows can be many. They are drawn as they are scrolled to, and the title scrolls away with them. */
export function PageList<Item>({
  title, subtitle, refreshing = false, onRefresh, header, data, keyExtractor, renderItem, footer,
}: PageListProps<Item>) {
  const refreshControl = usePageRefreshControl(refreshing, onRefresh);
  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={[styles.scrollContent, styles.listContent]}
      data={data}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      alwaysBounceVertical={Boolean(onRefresh)}
      keyboardShouldPersistTaps="handled"
      // The keyboard would cover the end of the list.
      keyboardDismissMode="on-drag"
      refreshControl={refreshControl}
      ListHeaderComponent={(
        <>
          <PageHeading title={title} subtitle={subtitle} />
          {header}
        </>
      )}
      ListFooterComponent={<>{footer}<Spacer size="3xl" /></>}
      ListFooterComponentStyle={styles.listFooter}
    />
  );
}

function PageHeading({ title, subtitle }: Pick<PageProps, "title" | "subtitle">) {
  return (
    <>
      <Spacer size="lg" />
      {title ? (
        <>
          <View testID="page-heading" style={styles.heading}>
            <Text style={styles.title}>{title}</Text>
            {subtitle ? (
              <>
                <Spacer size="xs" />
                <Text style={styles.subtitle}>{subtitle}</Text>
              </>
            ) : null}
          </View>
          <Spacer size="xl" />
        </>
      ) : null}
    </>
  );
}

function usePageRefreshControl(refreshing: boolean, onRefresh: (() => void) | undefined) {
  const { theme } = useUnistyles();
  if (!onRefresh) return undefined;
  return (
    <RefreshControl
      testID="page-refresh-control"
      refreshing={refreshing}
      onRefresh={withRefreshTap(onRefresh)}
      tintColor={theme.v2.appColors.ink}
      colors={[theme.v2.appColors.ink]}
      progressBackgroundColor={theme.v2.appColors.canvas}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.v2.appColors.canvas,
  },
  scrollContent: {
    flexGrow: 1,
  },
  content: {
    flex: 1,
    paddingHorizontal: 20,
  },
  listContent: {
    paddingHorizontal: 20,
  },
  listFooter: {
    flexGrow: 1,
  },
  heading: {},
  title: {
    fontFamily: theme.v2.fonts.display,
    fontSize: 28,
    letterSpacing: -0.7,
    color: theme.v2.appColors.ink,
  },
  subtitle: {
    fontFamily: theme.v2.fonts.body,
    fontSize: 14,
    lineHeight: 20,
    color: theme.v2.appColors.muted,
  },
}));
