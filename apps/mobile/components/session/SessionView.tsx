import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";

import { MBanner } from "@/components/m/Banner";
import { MSegmentedControl } from "@/components/m/SegmentedControl";
import { KeyAccessoryBar, applyArmedCtrl } from "@/components/session/KeyAccessoryBar";
import { TerminalSurface, type TerminalSurfaceHandle } from "@/components/TerminalSurface";
import { Button, Chip, Icon, PressableScale } from "@/components/ui";
import { ChildBlockedCards } from "@/components/session/ChildBlockedCards";
import { ChildCardStrip } from "@/components/session/ChildCardStrip";
import { ChildrenSheet } from "@/components/session/ChildrenSheet";
import { SpawnPicker } from "@/components/session/SpawnPicker";
import { SteerSheet } from "@/components/session/SteerSheet";
import { useSessionAgents } from "@/lib/session/use-session-agents";
import { BackIcon } from "@/components/ui/icons";
import { AnalyticsMask } from "@/lib/analytics";
import { mTokens } from "@/lib/m-tokens";
import { RECONNECTING_AFTER_MS } from "@/lib/studio/connection-grace";
import type { StudioSession } from "@/lib/studio/model";
import type { AgentNode } from "@matrix-os/contracts/mobile";
import { sessionHref } from "@/lib/studio/session-routes";
import { useAfter } from "@/lib/session/use-after";
import { useSessionConnection } from "@/lib/session/use-session-connection";
import { terminalWorkspaceOf, useNewTabBeside } from "@/lib/session/use-new-tab-beside";

export interface SessionViewProps {
  /** Every computer, for spawning on another one (M3.8). */
  computers?: readonly { id: string; label: string; online: boolean }[];
  computerId: string;
  computerLabel: string;
  session: StudioSession | null;
  sessionId: string;
  /** Other tabs in the same workspace (M3.5). */
  siblings: readonly StudioSession[];
  onRestart?: () => Promise<string | null>;
  active?: boolean;
}

// The mask is a View that also hides its contents from session replay; typed as one so it takes a style.
const MaskedView = AnalyticsMask as unknown as typeof View;

/** M3.12 failed and the ended terminal: Retry, or Restart in place when the computer can (D43). */
function SessionStoppedOverlay({ ended, exitCode, onRestart, onRestarted, onRetry }: {
  ended: boolean;
  exitCode: number | null;
  onRestart?: () => Promise<string | null>;
  onRestarted: (sessionId: string) => void;
  onRetry: () => void;
}) {
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const restart = (run: () => Promise<string | null>) => {
    setRestartFailed(false);
    setRestarting(true);
    void run().then((next) => {
      setRestarting(false);
      if (next) onRestarted(next);
      else setRestartFailed(true);
    });
  };
  return (
    <View style={styles.overlay} testID={`session-${ended ? "ended" : "failed"}`}>
      <Text style={styles.overlayTitle}>{ended ? `Ended${exitCode !== null ? ` · exit ${exitCode}` : ""}` : "Can't reach this session"}</Text>
      <Text style={styles.overlayText}>{ended ? "Its output stays on the computer." : "The computer didn't answer in time."}</Text>
      {ended && onRestart ? <Button testID="session-restart" label="Restart" loading={restarting} onPress={() => restart(onRestart)} /> : null}
      {ended && !onRestart ? (
        <>
          <Text style={styles.overlayText}>Restart unavailable</Text>
          <Text style={styles.overlayText}>Restart needs the computer to replay this command. Coming soon.</Text>
        </>
      ) : null}
      {ended ? null : <Button testID="session-retry" label="Retry" onPress={onRetry} />}
      {restartFailed ? <Text accessibilityRole="alert" style={styles.overlayText}>Could not restart this session. Try again.</Text> : null}
    </View>
  );
}

/** M3 Session view: observe (M3.1), take control with the key bar (M3.2), tabs (M3.5), reconnect (M3.11), failed (M3.12), attaching (M3.13). */
export function SessionView({ computerId, computerLabel, session, sessionId, siblings, onRestart, computers = [], active = true }: SessionViewProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const surface = useRef<TerminalSurfaceHandle | null>(null);
  const listedEnded = session?.kind === "terminal" && session.status === "done";
  const connection = useSessionConnection(computerId, sessionId, surface, active && !listedEnded);
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const { mode } = connection;
  const phase = listedEnded ? "ended" : mode.phase;
  const showAttaching = useAfter(phase === "attaching", mTokens.skeletonDelayMs);
  const showReconnecting = useAfter(phase === "reconnecting", RECONNECTING_AFTER_MS);
  const controlling = phase === "controlling" || (phase === "reconnecting" && mode.resumeTo === "controlling");
  const ended = phase === "ended";
  const title = session ? (session.agent ? `${session.name} · ${session.agent}` : session.name) : "Session";
  const name = session?.name ?? "agent";
  const agents = useSessionAgents(computerId, sessionId, name, (id) => computers.find((computer) => computer.id === id)?.label ?? computerLabel);
  const openChild = (child: AgentNode) => {
    if (child.sessionRef) router.push(sessionHref(child.where.computerId ?? computerId, child.sessionRef) as never);
  };
  // M3.10: children waiting on the person, answered here through their Inbox item.
  const blocked = (agents.children ?? []).filter((child) => child.status === "needs_you");
  // M3.5: a terminal session's ref is `workspaceId:tabId`; New tab opens beside it in that workspace.
  const workspaceId = session?.kind === "terminal" || session === null ? terminalWorkspaceOf(sessionId) : null;
  const newTab = useNewTabBeside(computerId, workspaceId, (ref) => router.replace(sessionHref(computerId, ref) as never));

  const typed = (data: string) => {
    const { data: out, used } = applyArmedCtrl(data, ctrlArmed);
    if (used) setCtrlArmed(false);
    connection.send(out);
  };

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
      </View>
      {phase === "observing" || phase === "controlling" ? (
        // M3.1/M3.2 `3218:190225`: Observe never steals the session; Control asks for the writer lease.
        <View style={styles.inset}>
          <MSegmentedControl
            accessibilityLabel="Observe or control"
            options={[
              { id: "observe", label: "Observe", testID: "session-release-control" },
              { id: "control", label: "Control", testID: "session-take-control" },
            ]}
            selected={phase === "controlling" ? "control" : "observe"}
            onSelect={(id) => (id === "control" ? connection.takeControl() : connection.releaseControl())}
          />
        </View>
      ) : null}

      {siblings.length > 1 || workspaceId ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tiles} testID="session-tab-tiles">
          {siblings.length > 1 ? siblings.map((tab) => (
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
          )) : null}
          {workspaceId ? (
            // M3.5: a new tab beside this one, in the same workspace, opened at once.
            <PressableScale
              testID="session-new-tab"
              accessibilityRole="button"
              accessibilityLabel="New tab"
              accessibilityState={{ disabled: newTab.busy }}
              disabled={newTab.busy}
              onPress={() => void newTab.open()}
              style={styles.tile}
            >
              <Text numberOfLines={1} style={styles.tileLabel}>+ New tab</Text>
            </PressableScale>
          ) : null}
        </ScrollView>
      ) : null}
      {newTab.failed ? <View style={styles.inset}><MBanner testID="session-new-tab-failed" tone="error" message="Couldn't open a new tab. Try again." /></View> : null}

      {agents.children !== null ? (
        <View style={styles.agentRow}>
          {agents.canSteer ? <Chip testID="session-steer" label="Steer" onPress={() => agents.openSteer()} /> : null}
          <Chip testID="session-spawn" label="Spawn…" onPress={agents.openSpawn} />
          {agents.children && agents.children.length > 0 ? (
            <Chip testID="session-children" label={`Children · ${agents.children.length}`} onPress={agents.openChildren} />
          ) : null}
        </View>
      ) : null}
      {agents.children ? <ChildCardStrip nodes={agents.children} onOpen={openChild} /> : null}
      {blocked.length > 0 ? <ChildBlockedCards blocked={blocked} parentName={name} parentComputerId={computerId} now={Date.now()} onOpenChild={openChild} /> : null}
      {agents.notice ? <View style={styles.inset}><MBanner testID="session-agents-notice" tone={agents.notice.tone} message={agents.notice.message} /></View> : null}
      {mode.leaseRevoked && mode.phase === "observing" ? (
        <View style={styles.inset}><MBanner testID="session-lease-revoked" tone="info" message="Another device took control. You're watching." actionLabel="Resume here" onAction={connection.takeControl} /></View>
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
          <SessionStoppedOverlay
            ended={ended}
            exitCode={mode.exitCode}
            onRestart={onRestart}
            onRestarted={(next) => router.replace(sessionHref(computerId, next) as never)}
            onRetry={connection.retry}
          />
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
      <SteerSheet
        visible={agents.steerOpen}
        name={name}
        childNodes={agents.children ?? []}
        initialMode={agents.steerMode}
        busy={agents.busy}
        error={agents.error}
        onClose={agents.close}
        onSend={(text, mode) => void agents.steer(text, mode)}
      />
      {agents.children && agents.children.length > 0 ? (
        <ChildrenSheet
          visible={agents.childrenOpen}
          childNodes={agents.children}
          now={Date.now()}
          onClose={agents.close}
          onOpen={(child) => { agents.close(); openChild(child); }}
          onMessageAll={agents.children.some((child) => child.status !== "done" && child.status !== "failed") ? () => agents.openSteer("all") : undefined}
        />
      ) : null}
      <SpawnPicker visible={agents.spawnOpen} computers={computers} busy={agents.busy} error={agents.error} onClose={agents.close} onSpawn={(choice) => void agents.spawn(choice)} />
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
  agentRow: { flexDirection: "row", gap: theme.v2.space[8], paddingHorizontal: mTokens.margin, paddingVertical: theme.v2.space[4] },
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
