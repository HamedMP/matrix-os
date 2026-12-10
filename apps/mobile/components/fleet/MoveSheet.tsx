import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { moveSheetView, type MobileMoveOption, type MobileMoveOptions } from "@matrix-os/contracts/mobile";

import { Button, PressableScale, ProviderLogo, Sheet } from "@/components/ui";
import { FeatureUnsupportedError, useMobileClient } from "@/lib/client";
import { mTokens } from "@/lib/m-tokens";
import { providerArtwork } from "@/lib/provider-logos";

const hasArtwork = (harness: string): harness is keyof typeof providerArtwork => Object.hasOwn(providerArtwork, harness);

/**
 * M17.3 Move to another harness `3327:219780` on Native: pick where the agent
 * continues; it keeps its worktree and brief, and the old session stops last.
 */
export function MoveSheet({ visible, options, error, busy, failed, onClose, onConfirm }: {
  visible: boolean;
  options: MobileMoveOptions | undefined;
  error: unknown;
  busy: boolean;
  failed: boolean;
  onClose: () => void;
  onConfirm: (option: MobileMoveOption) => void;
}) {
  const [picked, setPicked] = useState<number | null>(null);
  const view = options ? moveSheetView(options) : null;
  const selected = picked ?? view?.defaultIndex ?? -1;
  return (
    <Sheet visible={visible} onClose={onClose} testID="move-sheet">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>{view?.title ?? "Move"}</Text>
        {view?.subtitle ? <Text style={styles.subtitle}>{view.subtitle}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error instanceof FeatureUnsupportedError ? "Update Matrix on this computer to move agents." : "Couldn't load where it can move."}</Text> : null}
        {view ? (
          <View accessibilityRole="radiogroup" accessibilityLabel="Move to" style={styles.options}>
            {view.options.map((option, index) => {
              const checked = index === selected;
              return (
                <PressableScale
                  key={option.title}
                  accessibilityRole="radio"
                  accessibilityLabel={`${option.title}, ${option.detail}`}
                  accessibilityState={{ checked, disabled: option.disabled }}
                  disabled={option.disabled}
                  onPress={() => setPicked(index)}
                  style={[styles.option, checked && styles.optionChecked, option.disabled && styles.optionDisabled]}
                >
                  <View style={[styles.radio, checked && styles.radioChecked]} />
                  {hasArtwork(option.harness) ? <ProviderLogo provider={option.harness} size={18} /> : null}
                  <View style={styles.optionText}>
                    <Text style={styles.optionTitle}>{option.title}</Text>
                    <Text style={styles.optionDetail}>{option.detail}</Text>
                  </View>
                </PressableScale>
              );
            })}
          </View>
        ) : null}
        {view ? <Text style={styles.footer}>{view.footer}</Text> : null}
        {failed ? <Text accessibilityRole="alert" style={styles.error}>Couldn&apos;t move it. Try again.</Text> : null}
        <Button
          label={view && selected >= 0 ? view.buttonLabel(selected) : "Move"}
          fullWidth
          loading={busy}
          disabled={!options || selected < 0 || busy}
          onPress={() => { const option = options?.options[selected]; if (option) onConfirm(option); }}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: mTokens.margin, gap: theme.v2.space[12] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  subtitle: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  options: { gap: theme.v2.space[8] },
  option: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], minHeight: 60, paddingHorizontal: theme.v2.space[12], borderRadius: theme.v2.radius.card, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
  optionChecked: { borderColor: theme.v2.colors.textDefault, backgroundColor: theme.v2.colors.card },
  optionDisabled: { opacity: 0.5 },
  radio: { width: 18, height: 18, borderRadius: theme.v2.radius.full, borderWidth: 1.5, borderColor: theme.v2.colors.textSubtle },
  radioChecked: { borderWidth: 6, borderColor: theme.v2.colors.textDefault },
  optionText: { flex: 1 },
  optionTitle: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  optionDetail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  footer: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));

/** The Move sheet for one agent on the home computer: loads its targets and moves it. */
export function MoveAgentSheet({ computerId, nodeId, onClose }: { computerId: string; nodeId: string; onClose: () => void }) {
  const client = useMobileClient();
  const queryClient = useQueryClient();
  const options = useQuery({
    queryKey: ["move-options", computerId, nodeId],
    queryFn: () => client.computer(computerId).agents.moveOptions(nodeId),
    retry: (failures, error) => !(error instanceof FeatureUnsupportedError) && failures < 1,
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const confirm = async (option: MobileMoveOption) => {
    setBusy(true);
    setFailed(false);
    try {
      await client.computer(computerId).agents.startMove(nodeId, option);
      void queryClient.invalidateQueries({ queryKey: ["mission-needs-you"] });
      void queryClient.invalidateQueries({ queryKey: ["fleet"] });
      onClose();
    } catch (failure: unknown) {
      console.warn("[mobile] move failed", failure instanceof Error ? failure.name : typeof failure);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return <MoveSheet visible options={options.data} error={options.error} busy={busy} failed={failed} onClose={onClose} onConfirm={(option) => void confirm(option)} />;
}
