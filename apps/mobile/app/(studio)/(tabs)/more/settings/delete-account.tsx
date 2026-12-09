import { Alert, Linking, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import ArrowUpRight01Icon from "@hugeicons/core-free-icons/ArrowUpRight01Icon";

import { MBanner } from "@/components/m/Banner";
import { SettingsCard, SettingsLinkRow, SettingsSectionTitle, StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button } from "@/components/ui";
import { formatDeletionDeadline, isDeletionClosed, isDeletionScheduled } from "@/lib/account-deletion";
import type { AccountDeletionStatus } from "@/lib/settings-client";
import { useStudioAccountDeletion, useStudioAccountExport } from "@/lib/studio/use-account-settings";

function openLink(url: string) {
  Linking.openURL(url).catch((error: unknown) => {
    console.warn("[mobile] download link did not open", error instanceof Error ? error.name : "unknown");
  });
}

function StatusNotice({ status }: { status: AccountDeletionStatus | undefined }) {
  if (isDeletionScheduled(status) && status) {
    const deadline = formatDeletionDeadline(status);
    return (
      <View style={styles.notice}>
        <Text accessibilityRole="header" style={styles.noticeTitle}>Deletion scheduled</Text>
        <Text style={styles.body}>{deadline ? `Erasure starts ${deadline}. You can cancel until then.` : "You can cancel until erasure starts."}</Text>
      </View>
    );
  }
  if (isDeletionClosed(status)) {
    return (
      <View style={styles.notice}>
        <Text accessibilityRole="header" style={styles.noticeTitle}>{status?.status === "completed" ? "Account deleted" : "Deletion in progress"}</Text>
        <Text style={styles.body}>Data download and cancellation are closed.</Text>
      </View>
    );
  }
  return null;
}

/** Export and delete (frame-gated in M12): files are kept on screen until the server answers. */
export default function StudioDeleteAccountScreen() {
  const deletion = useStudioAccountDeletion();
  const exporter = useStudioAccountExport();
  const status = deletion.status;
  const closed = isDeletionClosed(status);
  const scheduled = isDeletionScheduled(status);
  const busy = deletion.isRequesting || deletion.isCancelling;

  function confirmDeletion() {
    if (busy) return;
    Alert.alert(
      "Delete your account?",
      "Your account, computers and personal data will be permanently removed after five days. Billing stops now and does not restart if you cancel.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete account", style: "destructive", onPress: deletion.request },
      ],
    );
  }

  return (
    <StudioSettingsScreen backLabel="Account" title="Export and delete" subtitle="Download your data, then delete your account">
      {deletion.isError && !status ? (
        <MBanner tone="error" message="Account deletion is unavailable right now." actionLabel="Retry" onAction={deletion.reload} />
      ) : null}
      <StatusNotice status={status} />
      {closed ? null : (
        <View style={styles.section}>
          <SettingsSectionTitle>Export</SettingsSectionTitle>
          <Text style={styles.body}>Backed-up files are download links that expire soon, so they are fetched when you ask.</Text>
          <Button label="Get backed-up files" variant="secondary" fullWidth loading={exporter.isLoading} onPress={exporter.load} />
          {exporter.error ? <Text accessibilityRole="alert" style={styles.error}>{exporter.error}</Text> : null}
          {exporter.files && exporter.files.length === 0 ? (
            <Text style={styles.body}>{exporter.hasMore ? "No backed-up files found so far." : "No backed-up files were found."}</Text>
          ) : null}
          {exporter.files && exporter.files.length > 0 ? (
            <SettingsCard>
              {exporter.files.map((file) => (
                <SettingsLinkRow key={file.url} label={file.name} icon={ArrowUpRight01Icon} accessibilityLabel={`Download ${file.name}`} onPress={() => openLink(file.url)} />
              ))}
            </SettingsCard>
          ) : null}
          {exporter.hasMore ? <Button label="Load more files" variant="text" loading={exporter.isLoading} onPress={exporter.loadMore} /> : null}
          {exporter.instructions.map((line) => <Text key={line} style={styles.body}>{line}</Text>)}
        </View>
      )}
      {deletion.enabled && !closed ? (
        <View style={styles.section}>
          <SettingsSectionTitle>Delete</SettingsSectionTitle>
          {deletion.actionError ? <Text accessibilityRole="alert" style={styles.error}>{deletion.actionError}</Text> : null}
          {scheduled ? (
            <Button label="Cancel account deletion" variant="outline" fullWidth loading={deletion.isCancelling} onPress={deletion.cancel} />
          ) : (
            <Button label="Delete account" variant="outline" fullWidth loading={deletion.isRequesting} disabled={!status} onPress={confirmDeletion} />
          )}
        </View>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.v2.space[12] },
  notice: { gap: theme.v2.space[4], padding: theme.v2.space[16], borderRadius: theme.v2.radius.card, backgroundColor: theme.v2.colors.card },
  noticeTitle: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
  body: { ...theme.v2.text.label, color: theme.v2.colors.textSubtle },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
