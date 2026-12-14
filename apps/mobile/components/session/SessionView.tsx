import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { KeyAccessoryBar, applyArmedCtrl } from "@/components/session/KeyAccessoryBar";
import { TerminalSurface, type TerminalSurfaceHandle } from "@/components/TerminalSurface";
import { Button, Icon, PressableScale } from "@/components/ui";
import { BackIcon } from "@/components/ui/icons";
import { AnalyticsMask } from "@/lib/analytics";
import { mTokens } from "@/lib/m-tokens";
import { RECONNECTING_AFTER_MS } from "@/lib/studio/connection-grace";
import type { StudioSession } from "@/lib/studio/model";
import { sessionHref } from "@/lib/studio/session-routes";
import { useAfter } from "@/lib/session/use-after";
import { useSessionConnection } from "@/lib/session/use-session-connection";

export interface SessionViewProps {
  computerId: string;
  computerLabel: string;
  session: StudioSession | null;
  sessionId: string;
  /** Other tabs in the same workspace (M3.5). */
  siblings: readonly StudioSession[];
  onRestart?: () => Promise<string | null>;
  /** Whether this route has focus and may attach to the terminal. */
  active?: boolean;
}

// The mask is a View that also hides its contents from session replay; typed as one so it takes a style.
const MaskedView = AnalyticsMask as unknown as typeof View;

/** M3 Session view: observe (M3.1), take control with the key bar (M3.2), tabs (M3.5), reconnect (M3.11), failed (M3.12), attaching (M3.13). */
export function SessionView({ computerId, computerLabel, session, sessionId, siblings, onRestart, active = true }: SessionViewProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const surface = useRef<TerminalSurfaceHandle | null>(null);
  const listedEnded = session?.kind === "terminal" && session.status === "done";
  const connection = useSessionConnection(computerId, sessionId, surface, active && !listedEnded);
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const { mode } = connection;
  const phase = listedEnded ? "ended" : mode.phase;
  const showAttaching = useAfter(phase === "attaching", mTokens.skeletonDelayMs);
  const showReconnecting = useAfter(phase === "reconnecting", RECONNECTING_AFTER_MS);
  const controlling = phase === "controlling" || (phase === "reconnecting" && mode.resumeTo === "controlling");
  const ended = phase === "ended";
  const title = session ? (session.agent ? `${session.name} · ${session.agent}` : session.name) : "Session";

  const typed = (data: string) => {
    const { data: out, used } = applyArmedCtrl(data, ctrlArmed);
    if (used) setCtrlArmed(false);
    connection.send(out);
  };

  // The app draws the keyboard over the window on Android too, so pad on both platforms.
  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <PressableScale accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={styles.iconButton}>
          <Icon icon={BackIcon} size={22} />
        </PressableScale>
        <View style={styles.titleBox}>
          <Text numberOfLines={1} accessibilityRole="header" style={styles.title}>{title}</Text>
          <Text numberOfLines={1} style={styles.subtitle}>{ended ? computerLabel : `${computerLabel} · ${controlling ? "You're typing" : "Watching"}`}</Text>
        </View>
        {phase === "observing" ? (
          <Button testID="session-take-control" label={mode.leaseRevoked ? "Resume here" : "Take control"} onPress={connection.takeControl} />
        ) : phase === "controlling" ? (
          <Button testID="session-release-control" label="Watch" variant="secondary" onPress={connection.releaseControl} />
        ) : null}
      </View>

      {siblings.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tiles} testID="session-tab-tiles">
          {siblings.map((tab) => (
            <PressableScale
              key={tab.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab.id === sessionId }}
              accessibilityLabel={tab.name}
              onPress={() => {
                if (tab.id !== sessionId) router.replace(sessionHref(computerId, tab.id) as never);
              }}
              style={[styles.tile, tab.id === sessionId && styles.tileActive]}
            >
              <Text numberOfLines={1} style={styles.tileLabel}>{tab.name}</Text>
            </PressableScale>
          ))}
        </ScrollView>
      ) : null}

      {mode.leaseRevoked && mode.phase === "observing" ? (
        <View style={styles.inset}><MBanner testID="session-lease-revoked" tone="info" message="Another device took control. You're watching." /></View>
      ) : null}
      {connection.notSentNotice ? (
        <View style={styles.inset}><MBanner testID="session-not-sent" tone="error" message={connection.notSentNotice} /></View>
      ) : null}
      {showReconnecting ? (
        <View style={styles.inset}>
          <MBanner
            testID="session-reconnecting"
            tone="reconnecting"
            message={connection.inputPaused ? "Reconnecting, input paused" : controlling ? "Reconnecting… keys you type now are not sent." : "Reconnecting…"}
          />
        </View>
      ) : null}

      <MaskedView style={[styles.surface, showReconnecting && styles.dim]}>
        <TerminalSurface
          ref={surface}
          fontScale={1}
          onInput={typed}
          onKeys={connection.send}
          onBinary={connection.sendBinary}
          onResize={connection.resize}
        />
        {showAttaching ? (
          <View pointerEvents="none" style={styles.overlay} testID="session-attaching">
            <Text style={styles.overlayText}>Attaching…</Text>
          </View>
        ) : null}
        {ended || phase === "failed" ? (
          <View style={styles.overlay} testID={`session-${phase}`}>
            <Text style={styles.overlayTitle}>
              {ended ? `Ended${mode.exitCode !== null ? ` · exit ${mode.exitCode}` : ""}` : "Can't reach this session"}
            </Text>
            <Text style={styles.overlayText}>
              {ended ? "Its output stays on the computer." : "The computer didn't answer in time."}
            </Text>
            {ended && onRestart ? (
              <Button
                testID="session-restart"
                label="Restart"
                loading={restarting}
                onPress={() => {
                  setRestarting(true);
                  void onRestart().then((next) => {
                    setRestarting(false);
                    if (next) router.replace(sessionHref(computerId, next) as never);
                  });
                }}
              />
            ) : null}
            {ended && !onRestart ? <Text style={styles.overlayText}>Restart unavailable</Text> : null}
            {phase === "failed" ? (
              <Button testID="session-retry" label="Retry" onPress={connection.retry} />
            ) : null}
          </View>
        ) : null}
      </MaskedView>

      {controlling ? (
        <KeyAccessoryBar
          testID="session-key-bar"
          onSend={connection.send}
          ctrlArmed={ctrlArmed}
          onCtrlArmedChange={setCtrlArmed}
          disabled={connection.inputPaused}
        />
      ) : null}
      <View style={{ height: insets.bottom }} />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create((theme) => ({
  screen: { flex: 1, backgroundColor: theme.v2.colors.background },
  header: { flexDirection: "row", alignItems: "center", gap: theme.v2.space[8], paddingHorizontal: theme.v2.space[8], minHeight: mTokens.touch + 8 },
  iconButton: { width: mTokens.touch, height: mTokens.touch, alignItems: "center", justifyContent: "center" },
  titleBox: { flex: 1, minWidth: 0 },
  title: { ...theme.v2.text.headline, color: theme.v2.colors.textDefault },
  subtitle: { ...theme.v2.text.footnote, color: theme.v2.colors.textSubtle },
  tiles: { gap: theme.v2.space[8], paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  tile: { minHeight: 32, justifyContent: "center", paddingHorizontal: theme.v2.space[12], borderRadius: theme.v2.radius.badge, backgroundColor: theme.v2.colors.controlSecondary, maxWidth: 160 },
  tileActive: { backgroundColor: theme.v2.colors.controlPrimary },
  tileLabel: { ...theme.v2.text.footnoteMedium, color: theme.v2.colors.textDefault },
  inset: { paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
  surface: { flex: 1 },
  dim: { opacity: 0.5 },
  overlay: {
    position: "absolute", top: 0, right: 0, bottom: 0, left: 0,
    alignItems: "center", justifyContent: "center", gap: theme.v2.space[12], paddingHorizontal: theme.v2.space[24],
    backgroundColor: theme.v2.colors.scrim,
  },
  overlayTitle: { ...theme.v2.text.headline, color: theme.v2.colors.textInverse, textAlign: "center" },
  overlayText: { ...theme.v2.text.label, color: theme.v2.colors.textInverse, textAlign: "center" },
}));
