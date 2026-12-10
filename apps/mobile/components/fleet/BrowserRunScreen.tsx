import * as LocalAuthentication from "expo-local-authentication";
import { useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { browserDecisionButtons, browserRunView, browserStepText, type MobileBrowserRun, type MobileBrowserRunStep } from "@matrix-os/contracts/mobile";

import { MBanner } from "@/components/m/Banner";
import { StudioSettingsScreen } from "@/components/studio-settings/SettingsChrome";
import { Button } from "@/components/ui";
import { AnalyticsMask } from "@/lib/analytics";

const MaskedView = AnalyticsMask as unknown as typeof View;
type Decision = "allow_once" | "allow_in_chat" | "not_now" | "cancel";

/**
 * M16.1 watch a run, M16.2 approve a risky step with Face ID, M16.3 take control
 * / hand back and M16.6 run finished, on Native. Allowing a risky step needs Face
 * ID or the passcode; Not now, stopping and taking control do not.
 * The live view stream (M16.0) is not built yet.
 * swarm-stub: the decision is sent without the WS-4/browser `mobile_action` proof until its wire format exists.
 */
export function BrowserRunScreen({ run, steps, error, onDecide, onControl }: {
  run: MobileBrowserRun | undefined;
  steps: readonly MobileBrowserRunStep[];
  error: unknown;
  onDecide: (decision: Decision) => Promise<void>;
  onControl: (action: "takeControl" | "handBack" | "stop") => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const view = run ? browserRunView(run) : null;

  const act = async (action: () => Promise<void>, message: string) => {
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch (cause: unknown) {
      console.warn("[mobile] browser run action failed", cause instanceof Error ? cause.name : typeof cause);
      setFailure(message);
    } finally {
      setBusy(false);
    }
  };
  const decide = async (decision: Decision) => {
    if (decision === "allow_once" || decision === "allow_in_chat") {
      const presence = await LocalAuthentication.authenticateAsync({ promptMessage: view?.approval?.title ?? "Allow this step", cancelLabel: "Cancel", disableDeviceFallback: false });
      if (!presence.success) {
        setFailure("Allowing needs Face ID or your passcode.");
        return;
      }
    }
    await act(() => onDecide(decision), "Couldn't send your answer. Try again.");
  };

  return (
    <StudioSettingsScreen backLabel="Browser runs" title={view?.title ?? "Browser run"} subtitle={view?.subtitle}>
      {error ? <MBanner tone="error" message="Couldn't load this run." /> : null}
      {view ? (
        <MaskedView style={styles.body}>
          <View style={styles.statusLine}>
            <Text style={styles.status}>{view.status}</Text>
            {view.lastStep ? <Text numberOfLines={1} style={styles.muted}>{view.lastStep}</Text> : null}
          </View>
          {view.reason ? <Text style={styles.muted}>{view.reason}</Text> : null}
          {view.approval && run?.approval ? (
            <View style={styles.approval}>
              <Text accessibilityRole="header" style={styles.title}>{view.approval.title}</Text>
              <Text style={styles.muted}>{view.approval.where}</Text>
              {view.approval.amount ? <Text style={styles.amount}>{view.approval.amount}</Text> : null}
              {view.approval.why ? <Text style={styles.body2}>{`The agent says: ${view.approval.why}`}</Text> : null}
              {view.approval.fields.map((field) => <Text key={field.label} style={styles.mono}>{`${field.label}: ${field.value}`}</Text>)}
              <View style={styles.actions}>
                {browserDecisionButtons(run.approval.riskClass).map((button) => (
                  <Button key={button.decision} label={button.label} variant={button.decision === "allow_once" ? "filled" : "secondary"} disabled={busy} onPress={() => void decide(button.decision)} />
                ))}
              </View>
            </View>
          ) : null}
          {view.result ? (
            <View style={styles.result}>
              <Text accessibilityRole="header" style={styles.title}>{view.result.headline}</Text>
              {view.result.detail ? <Text style={styles.body2}>{view.result.detail}</Text> : null}
              <Text style={styles.muted}>{view.result.summary}</Text>
            </View>
          ) : null}
          <View style={styles.actions}>
            {view.canTakeControl ? <Button label="Take control" variant="secondary" disabled={busy} onPress={() => void act(() => onControl("takeControl"), "Couldn't take control. Try again.")} /> : null}
            {view.canHandBack ? <Button label="Hand back" disabled={busy} onPress={() => void act(() => onControl("handBack"), "Couldn't hand back. Try again.")} /> : null}
            {view.canStop ? <Button label="Stop" variant="text" disabled={busy} onPress={() => void act(() => onControl("stop"), "Couldn't stop the run. Try again.")} /> : null}
          </View>
          {failure ? <Text accessibilityRole="alert" style={styles.error}>{failure}</Text> : null}
          {steps.map((step) => (
            <View key={step.seq} style={styles.step}>
              <Text numberOfLines={1} style={[styles.body2, step.state === "failed" && styles.error]}>{browserStepText(step)}</Text>
              {step.state === "needs_you" ? <Text style={styles.needs}>Needs you</Text> : null}
            </View>
          ))}
        </MaskedView>
      ) : null}
    </StudioSettingsScreen>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { gap: theme.v2.space[12] },
  statusLine: { flexDirection: "row", justifyContent: "space-between", gap: theme.v2.space[12] },
  status: { ...theme.v2.text.labelMedium, color: theme.v2.colors.textDefault },
  muted: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle, flexShrink: 1 },
  approval: { gap: theme.v2.space[6], padding: theme.v2.space[12], borderRadius: theme.v2.radius.field, borderWidth: 1, borderColor: theme.v2.colors.action, backgroundColor: theme.v2.colors.card },
  result: { gap: theme.v2.space[6], padding: theme.v2.space[12], borderRadius: theme.v2.radius.field, borderWidth: 1, borderColor: theme.v2.colors.borderSubtle },
  title: { ...theme.v2.text.bodySemiBold, color: theme.v2.colors.textDefault },
  amount: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  body2: { ...theme.v2.text.label, color: theme.v2.colors.textDefault },
  mono: { ...theme.v2.text.footnote, color: theme.v2.colors.textDefault, fontFamily: "Menlo" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.v2.space[8] },
  step: { flexDirection: "row", justifyContent: "space-between", minHeight: 32, alignItems: "center" },
  needs: { ...theme.v2.text.footnote, color: theme.v2.colors.action },
  error: { ...theme.v2.text.label, color: theme.v2.colors.danger },
}));
