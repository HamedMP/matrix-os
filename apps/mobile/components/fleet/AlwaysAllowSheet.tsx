import * as LocalAuthentication from "expo-local-authentication";
import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { alwaysAllowView, type MobilePendingPermission } from "@matrix-os/contracts/mobile";

import { Button, PressableScale, Sheet } from "@/components/ui";
import { mTokens } from "@/lib/m-tokens";

/**
 * M17.4 Always allow `3327:219876` on Native: a standing rule for this agent or
 * the whole project, after Face ID or the passcode. It approves the waiting request
 * now, expires 30 days after its last use and can be revoked.
 * swarm-stub: the WS-4 `mobile_action` proof is added when its wire format exists; until then presence is proved locally.
 */
export function AlwaysAllowSheet({ visible, pending, onClose, onAllow }: {
  visible: boolean;
  pending: MobilePendingPermission;
  onClose: () => void;
  onAllow: (scope: "agent" | "project") => Promise<void>;
}) {
  const view = alwaysAllowView(pending);
  const [scope, setScope] = useState<"agent" | "project">("agent");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allow = async () => {
    setError(null);
    const presence = await LocalAuthentication.authenticateAsync({ promptMessage: view.title, cancelLabel: "Cancel", disableDeviceFallback: false });
    if (!presence.success) {
      setError("Allowing needs Face ID or your passcode.");
      return;
    }
    setBusy(true);
    try {
      await onAllow(scope);
    } catch (failure: unknown) {
      console.warn("[mobile] always allow failed", failure instanceof Error ? failure.name : typeof failure);
      setError("Couldn't save the rule. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet visible={visible} onClose={onClose} testID="always-allow-sheet">
      <View style={styles.body}>
        <Text accessibilityRole="header" style={styles.title}>{view.title}</Text>
        <Text style={styles.summary}>{view.summary}</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Allow for" style={styles.options}>
          {view.scopes.map((option) => {
            const checked = option.scope === scope;
            return (
              <PressableScale
                key={option.scope}
                accessibilityRole="radio"
                accessibilityLabel={`${option.title}, ${option.detail}`}
                accessibilityState={{ checked, disabled: view.blocked !== null }}
                disabled={view.blocked !== null}
                onPress={() => setScope(option.scope)}
                style={[styles.option, checked && styles.optionChecked]}
              >
                <View style={[styles.radio, checked && styles.radioChecked]} />
                <View style={styles.optionText}>
                  <Text style={styles.optionTitle}>{option.title}</Text>
                  <Text style={styles.optionDetail}>{option.detail}</Text>
                </View>
              </PressableScale>
            );
          })}
        </View>
        <Text style={styles.footer}>{view.blocked ?? view.footer}</Text>
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button label="Allow with Face ID" fullWidth loading={busy} disabled={view.blocked !== null || busy} onPress={() => void allow()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: mTokens.margin, gap: theme.v2.space[12] },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  summary: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  options: { gap: theme.v2.space[8] },
  option: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[12], minHeight: 60, paddingHorizontal: theme.v2.space[12], borderRadius: theme.v2.radius.card, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
  optionChecked: { borderColor: theme.v2.colors.textDefault, backgroundColor: theme.v2.colors.card },
  radio: { width: 18, height: 18, borderRadius: theme.v2.radius.full, borderWidth: 1.5, borderColor: theme.v2.colors.textSubtle },
  radioChecked: { borderWidth: 6, borderColor: theme.v2.colors.textDefault },
  optionText: { flex: 1 },
  optionTitle: { ...theme.v2.text.body, color: theme.v2.colors.textDefault },
  optionDetail: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  footer: { ...theme.v2.text.footnote, color: theme.v2.colors.textTertiary },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
