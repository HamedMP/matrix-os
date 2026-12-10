import type { ReactElement, ReactNode } from "react";
import { RefreshControl, SectionList, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MSessionRow } from "@/components/m/SessionRow";
import { MSwipeActions } from "@/components/m/SwipeActions";
import { PressableScale } from "@/components/ui";
import { withRefreshTap } from "@/lib/haptics";
import { mTokens } from "@/lib/m-tokens";
import { offlineRowDetail } from "@matrix-os/contracts/mobile";
import type { StudioComputer, StudioSession } from "@/lib/studio/model";
import { computerLoadFailed, sessionKey, sessionKindLabel, type SessionPrefs, type SessionSection } from "@/lib/studio/sessions";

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
  /** Clock for each row's trailing time (M2.1). */
  now?: number;
  /** M2.12: the phone is offline; rows say how old their status is, approvals wait. */
  offline?: { lastUpdateAt: number | null };
}

function detailFor(session: StudioSession, computer: StudioComputer | undefined, withComputer: boolean): string | undefined {
  const parts: string[] = [];
  if (session.project) parts.push(session.project);
  if (withComputer && computer) parts.push(computer.label);
  parts.push(sessionKindLabel(session));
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
      renderSectionFooter={({ section }) => <SessionSectionFooter section={section} onRetry={props.onRetry} onShowMore={props.onShowMore} />}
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
              detail={props.offline
                ? offlineRowDetail(item, detailFor(item, computersById[item.computerId], props.showComputerInDetail) ?? "", props.offline.lastUpdateAt, props.now ?? Date.now())
                : detailFor(item, computersById[item.computerId], props.showComputerInDetail)}
              now={props.now}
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

/** A section's footer: its state banner and, when rows are paged, "Show more" (both together). */
export function SessionSectionFooter({ section, onRetry, onShowMore }: { section: SessionSection; onRetry: () => void; onShowMore: (key: string) => void }) {
  // Cached rows stay reachable while a computer reconnects: the banner and "Show more" render together.
  const more = section.hiddenCount > 0 ? (
    <PressableScale accessibilityRole="button" accessibilityLabel={`Show ${section.hiddenCount} more`} onPress={() => onShowMore(section.key)} style={styles.more}>
      <Text style={styles.openLabel}>{`Show ${Math.min(section.hiddenCount, 50)} more`}</Text>
    </PressableScale>
  ) : null;
  let banner: ReactNode = null;
  if (section.state === "error") {
    banner = (
      <View style={styles.inset}>
        <MBanner testID={`studio-section-error-${section.computerId}`} tone="error" message={computerLoadFailed(section.title)} actionLabel="Retry" onAction={onRetry} />
      </View>
    );
  } else if (section.state === "reconnecting") {
    banner = (
      <View style={styles.inset}>
        <MBanner testID={`studio-section-reconnecting-${section.computerId}`} tone="reconnecting" message="Reconnecting… rows show their last state." />
      </View>
    );
  } else if (section.state === "offline") {
    banner = (
      <View style={styles.inset}>
        {section.data.length > 0
          ? <MBanner testID={`studio-section-offline-${section.computerId}`} tone="offline" message="Offline. These are the last known states." actionLabel="Reconnect" onAction={onRetry} />
          : <MBanner testID={`studio-section-offline-${section.computerId}`} tone="offline" message="Offline. Sessions show again when it reconnects." />}
      </View>
    );
  } else if (section.state === "loading") {
    banner = <Text testID={`studio-section-loading-${section.computerId}`} style={styles.note}>Checking…</Text>;
  } else if (section.data.length === 0) {
    banner = <Text testID={`studio-section-empty-${section.computerId}`} style={styles.note}>No sessions</Text>;
  }
  if (!banner) return more;
  if (!more) return banner;
  return <View>{banner}{more}</View>;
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
