import type { ReactElement } from "react";
import { RefreshControl, SectionList, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MSessionRow } from "@/components/m/SessionRow";
import { MSwipeActions } from "@/components/m/SwipeActions";
import { PressableScale } from "@/components/ui";
import { withRefreshTap } from "@/lib/haptics";
import { mTokens } from "@/lib/m-tokens";
import type { StudioComputer, StudioSession } from "@/lib/studio/model";
import { sessionKey, type SessionPrefs, type SessionSection } from "@/lib/studio/sessions";

export interface SessionListProps {
  header: ReactElement;
  sections: SessionSection[];
  computersById: Readonly<Record<string, StudioComputer>>;
  prefs: SessionPrefs;
  renames: Readonly<Record<string, string>>;
  showComputerInDetail: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onOpen: (session: StudioSession) => void;
  onLongPress: (session: StudioSession) => void;
  onPin: (session: StudioSession) => void;
  onArchive: (session: StudioSession) => void;
  onRename: (session: StudioSession) => void;
  onRetry: () => void;
  onShowMore: (sectionKey: string) => void;
  onOpenComputer: (computerId: string) => void;
  empty: ReactElement | null;
}

function detailFor(session: StudioSession, computer: StudioComputer | undefined, withComputer: boolean): string | undefined {
  const parts: string[] = [];
  if (session.project) parts.push(session.project);
  if (withComputer && computer) parts.push(computer.label);
  parts.push(session.kind === "chat" ? "chat" : session.agent ? "agent" : "shell");
  return parts.join(" · ");
}

/** Virtualized Studio rows, one section per computer (or project), each with its own state. */
export function SessionList(props: SessionListProps) {
  const { sections, computersById, prefs, renames } = props;
  return (
    <SectionList
      testID="studio-session-list"
      sections={sections}
      keyExtractor={(session) => sessionKey(session)}
      stickySectionHeadersEnabled={false}
      initialNumToRender={14}
      maxToRenderPerBatch={12}
      windowSize={7}
      ListHeaderComponent={props.header}
      ListEmptyComponent={props.empty ?? undefined}
      refreshControl={<RefreshControl refreshing={props.refreshing} onRefresh={withRefreshTap(props.onRefresh)} />}
      renderSectionHeader={({ section }) => (
        <View style={styles.sectionHeader}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>{section.title}</Text>
          <PressableScale accessibilityRole="button" accessibilityLabel={`Open ${section.title}`} onPress={() => props.onOpenComputer(section.computerId)} style={styles.open}>
            <Text style={styles.openLabel}>Open</Text>
          </PressableScale>
        </View>
      )}
      renderSectionFooter={({ section }) => {
        if (section.state === "error") {
          return (
            <View style={styles.inset}>
              <MBanner testID={`studio-section-error-${section.computerId}`} tone="error" message="Can't reach this computer." actionLabel="Retry" onAction={props.onRetry} />
            </View>
          );
        }
        if (section.state === "reconnecting") {
          return (
            <View style={styles.inset}>
              <MBanner testID={`studio-section-reconnecting-${section.computerId}`} tone="reconnecting" message="Reconnecting… rows show their last state." />
            </View>
          );
        }
        if (section.state === "offline" && section.data.length > 0) {
          return (
            <View style={styles.inset}>
              <MBanner testID={`studio-section-offline-${section.computerId}`} tone="offline" message="Offline. These are the last known states." actionLabel="Reconnect" onAction={props.onRetry} />
            </View>
          );
        }
        if (section.state === "offline" && section.data.length === 0) {
          return (
            <View style={styles.inset}>
              <MBanner testID={`studio-section-offline-${section.computerId}`} tone="offline" message="Offline. Sessions show again when it reconnects." />
            </View>
          );
        }
        if (section.state === "loading") {
          return <Text testID={`studio-section-loading-${section.computerId}`} style={styles.note}>Checking…</Text>;
        }
        if (section.state === "ok" && section.data.length === 0) {
          return <Text testID={`studio-section-empty-${section.computerId}`} style={styles.note}>No sessions</Text>;
        }
        if (section.hiddenCount > 0) {
          return (
            <PressableScale accessibilityRole="button" accessibilityLabel={`Show ${section.hiddenCount} more`} onPress={() => props.onShowMore(section.key)} style={styles.more}>
              <Text style={styles.openLabel}>{`Show ${Math.min(section.hiddenCount, 50)} more`}</Text>
            </PressableScale>
          );
        }
        return null;
      }}
      renderItem={({ item, section }) => {
        const key = sessionKey(item);
        const shown = renames[key] ? { ...item, name: renames[key] } : item;
        const pinned = prefs.pinned.has(key);
        return (
          <MSwipeActions pinned={pinned} onPin={() => props.onPin(item)} onArchive={() => props.onArchive(item)}>
            <MSessionRow
              session={shown}
              pinned={pinned}
              dimmed={section.state === "offline" || section.state === "reconnecting"}
              detail={detailFor(item, computersById[item.computerId], props.showComputerInDetail)}
              onPress={() => props.onOpen(item)}
              onLongPress={() => props.onLongPress(item)}
              onAction={(action) => {
                if (action === "pin") props.onPin(item);
                else if (action === "archive") props.onArchive(item);
                else props.onRename(item);
              }}
            />
          </MSwipeActions>
        );
      }}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: mTokens.margin,
    paddingTop: theme.v2.space[16],
  },
  sectionTitle: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textSubtle },
  open: { minHeight: mTokens.touch, justifyContent: "center", paddingLeft: theme.v2.space[12] },
  openLabel: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  note: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle, paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[8] },
  more: { minHeight: mTokens.touch, justifyContent: "center", paddingHorizontal: mTokens.margin },
}));
