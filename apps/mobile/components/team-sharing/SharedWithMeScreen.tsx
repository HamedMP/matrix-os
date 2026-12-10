import { Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import Folder01Icon from "@hugeicons/core-free-icons/Folder01Icon";
import Message01Icon from "@hugeicons/core-free-icons/Message01Icon";
import ComputerTerminal01Icon from "@hugeicons/core-free-icons/ComputerTerminal01Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import { MOBILE_SHARING_COPY, type MobileSharedGroup, type MobileSharedRow } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { SettingsCard, SettingsLinkRow, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Icon } from "@/components/ui/Icon";
import { AnalyticsMask } from "@/lib/analytics";
import { mTokens } from "@/lib/m-tokens";

const MaskedView = AnalyticsMask as unknown as typeof View;

const KIND_ICON = { chat: Message01Icon, terminal: ComputerTerminal01Icon, project: Folder01Icon, folder: Folder01Icon, file: Folder01Icon, app: Folder01Icon } as const;

export interface SharedWithMeScreenProps {
  groups: readonly MobileSharedGroup[];
  loading: boolean;
  failed: boolean;
  /** "kiki added. You can look at it here." right after an Accept. */
  justAdded: string | null;
  onRetry: () => void;
  onOpen: (row: MobileSharedRow, group: MobileSharedGroup) => void;
}

function GroupHeader({ group }: { group: MobileSharedGroup }) {
  const { theme } = useUnistyles();
  const online = group.availability === "online";
  return (
    <View style={styles.groupHeader} testID={`shared-group-${group.key}`}>
      <View style={styles.avatar}><Text style={styles.avatarText}>{group.initial}</Text></View>
      <View style={styles.flex}>
        <Text style={styles.owner}>{group.owner}</Text>
        <Text style={styles.computer}>{group.computer}</Text>
      </View>
      <View style={[styles.dot, { backgroundColor: online ? theme.v2.colors.success : theme.v2.colors.textTertiary }]} />
      <Text style={styles.computer}>{online ? "Online" : "Offline"}</Text>
    </View>
  );
}

/** Figma 100.10 frame 2 on Native: the same groups as the desktop Team section; the phone always opens read only. */
export function SharedWithMeScreen({ groups, loading, failed, justAdded, onRetry, onOpen }: SharedWithMeScreenProps) {
  const { theme } = useUnistyles();
  return (
    <StudioSettingsScreen backLabel="More" title={MOBILE_SHARING_COPY.sharedWithMe}>
      {justAdded ? (
        <View style={styles.added} testID="shared-just-added">
          <Icon icon={CheckmarkCircle02Icon} size={14} color={theme.v2.colors.success} />
          <Text style={styles.addedText}>{`${justAdded} added. You can look at it here.`}</Text>
        </View>
      ) : null}
      {failed ? <MBanner tone="error" message="Couldn't load what's shared with you." actionLabel="Retry" onAction={onRetry} /> : null}
      {!loading && !failed && groups.length === 0 ? <Text style={styles.empty}>{MOBILE_SHARING_COPY.empty}</Text> : null}
      <MaskedView style={styles.groups}>
        {groups.map((group) => (
          <View key={group.key} style={styles.group}>
            <GroupHeader group={group} />
            <SettingsCard>
              {group.rows.map((row) => (
                <SettingsLinkRow
                  key={row.scopeId}
                  testID={`shared-row-${row.scopeId}`}
                  icon={KIND_ICON[row.kind]}
                  label={row.title}
                  detail={row.roleLine}
                  onPress={() => onOpen(row, group)}
                />
              ))}
            </SettingsCard>
          </View>
        ))}
      </MaskedView>
    </StudioSettingsScreen>
  );
}

export interface SharedItemScreenProps {
  title: string;
  kind: MobileSharedRow["kind"];
  where: string;
  /** Mounted only when the owner proves a signed read-only binding (WS-15); until then nothing is fetched. */
  reader: React.ReactNode | null;
}

const READ_ONLY_NOTE: Record<MobileSharedRow["kind"], string> = {
  terminal: MOBILE_SHARING_COPY.terminalInputOff,
  chat: MOBILE_SHARING_COPY.chatReadOnly,
  project: MOBILE_SHARING_COPY.folderReadOnly,
  folder: MOBILE_SHARING_COPY.folderReadOnly,
  file: MOBILE_SHARING_COPY.folderReadOnly,
  app: MOBILE_SHARING_COPY.chatReadOnly,
};

/** Frames 3 and 4: a shared item, read only on the phone. Without a verified reader it says so and fetches nothing. */
export function SharedItemScreen({ title, kind, where, reader }: SharedItemScreenProps) {
  return (
    <StudioSettingsScreen backLabel={MOBILE_SHARING_COPY.sharedWithMe} title={title} subtitle={where}>
      {reader ?? <MBanner testID="shared-open-unavailable" tone="info" message={MOBILE_SHARING_COPY.openUnavailable} />}
      <Text style={styles.note} testID="shared-read-only-note">{READ_ONLY_NOTE[kind]}</Text>
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: { flex: 1 },
  groups: { gap: theme.v2.space[16] },
  group: { gap: theme.v2.space[8] },
  groupHeader: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[8] },
  avatar: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: theme.v2.colors.controlSecondary },
  avatarText: { ...theme.v2.text.captionMedium, color: theme.v2.colors.textDefault },
  owner: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  computer: { ...theme.v2.text.caption, color: theme.v2.colors.textSubtle },
  dot: { width: 8, height: 8, borderRadius: 4 },
  added: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[8], padding: theme.v2.space[8], borderRadius: 10, backgroundColor: theme.v2.colors.controlSecondary },
  addedText: { ...theme.v2.text.caption, color: theme.v2.colors.textDefault },
  empty: { ...theme.v2.text.body, color: theme.v2.colors.textSubtle, paddingVertical: mTokens.margin },
  note: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle, textAlign: "center", padding: theme.v2.space[12], borderRadius: 10, backgroundColor: theme.v2.colors.controlSecondary },
}));
