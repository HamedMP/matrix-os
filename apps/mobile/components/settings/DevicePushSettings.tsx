import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Linking } from "react-native";
import { useAuth } from "@clerk/clerk-expo";
import { Button, Spacer, Text } from "@/components/ui";
import { SettingsSwitchRow } from "./SettingsSurface";
import type { NotificationComputer } from "@/lib/use-notification-computer";
import {
  disablePushNotifications, enablePushNotifications, isPushNotificationsEnabled, PushIdentityUnavailableError, type PushRegistrationSession,
} from "@/lib/push";
import { queuePushChange, subscribePushTurnedOff, waitForPushChanges } from "@/lib/push-registration-sync";
import {
  matchesNotificationDeliveryScope, notificationDeliveryGuard, SELF_HOSTED_NOTIFICATION_OWNER,
} from "@/lib/notifications/native-state";

type Scope = { active: boolean; computer: NotificationComputer };
type StatusRecovery = { ownerId: string; session: PushRegistrationSession; revision: number };
type PushState = { scope: Scope; enabled: boolean | null; target: boolean | null; error: boolean; identityUnavailable?: boolean; consentUnknown?: boolean };

export function DevicePushSettings({ computer }: { computer: NotificationComputer }) {
  const { isSignedIn, userId } = useAuth();
  const nativeOwner = isSignedIn ? userId ?? null : computer.client ? SELF_HOSTED_NOTIFICATION_OWNER : null;
  const scope = useMemo<Scope>(() => ({ active: true, computer }), [computer]);
  const currentScope = useRef(scope);
  useLayoutEffect(() => { currentScope.current = scope; }, [scope]);
  const [state, setState] = useState<PushState>({ scope, enabled: null, target: null, error: false });
  const pending = useRef<typeof scope | null>(null);
  const statusRevision = useRef(0);
  const current: PushState = state.scope === scope ? state : { scope, enabled: null, target: null, error: false };
  const active = () => scope.active && currentScope.current === scope;
  function change(update: Parameters<typeof setState>[0]) {
    if (scope.active && currentScope.current === scope) setState(update);
  }
  async function readStatus(expected?: PushRegistrationSession) {
    await waitForPushChanges();
    if (!active() || !computer.client) return null;
    const session = await computer.session();
    if (!active()) return null;
    if (!session || (expected && (session.ownerId !== expected.ownerId || session.gatewayUrl !== expected.gatewayUrl))) {
      throw new Error("Computer unavailable");
    }
    return isPushNotificationsEnabled(session);
  }
  async function reload(recovery?: StatusRecovery) {
    const revision = recovery?.revision ?? statusRevision.current;
    const canApplyStatus = () => active() && statusRevision.current === revision;
    const matchesScope = () => !recovery || matchesNotificationDeliveryScope(recovery.ownerId, recovery.session.gatewayUrl);
    if (!canApplyStatus() || pending.current === scope) return;
    pending.current = scope;
    try {
      if (!await matchesScope() || !canApplyStatus()) return;
      change({ scope, enabled: null, target: null, error: false });
      const enabled = await readStatus(recovery?.session);
      const stillSelected = await matchesScope();
      if (!canApplyStatus()) return;
      if (!stillSelected) throw new Error("Computer unavailable");
      change({ scope, enabled, target: null, error: false, consentUnknown: enabled === null && computer.client !== null });
    } catch (error: unknown) {
      if (!canApplyStatus()) return;
      console.warn("[mobile] Push status unavailable", error instanceof Error ? error.name : "unknown");
      change({ scope, enabled: null, target: null, error: true, identityUnavailable: error instanceof PushIdentityUnavailableError });
    } finally {
      if (pending.current === scope) pending.current = null;
    }
  }
  useEffect(() => {
    scope.active = true;
    void reload();
    const unsubscribe = subscribePushTurnedOff((key) => {
      if (!active() || key !== computer.key) return;
      // The confirmed opt-out supersedes any status read already in flight.
      statusRevision.current += 1;
      change((value) => ({ ...value, enabled: false, consentUnknown: false }));
    });
    return () => { scope.active = false; unsubscribe(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  async function toggle(enabled: boolean) {
    if (!active() || !computer.client || (current.enabled === null && !(current.consentUnknown || enabled && current.identityUnavailable)) || pending.current === scope) return;
    const isDeliveryCurrent = notificationDeliveryGuard();
    const canChange = () => active() && isDeliveryCurrent();
    if (!canChange()) return;
    pending.current = scope;
    change({ ...current, scope, target: enabled, error: false });
    let recovery: StatusRecovery | undefined;
    try {
      const session = await computer.session();
      if (!canChange()) return;
      if (!session) throw new Error("Computer unavailable");
      await queuePushChange(async () => {
        if (!canChange()) return;
        if (nativeOwner) recovery = { ownerId: nativeOwner, session, revision: statusRevision.current };
        if (enabled) await enablePushNotifications(session);
        else await disablePushNotifications(session);
      });
      if (canChange()) change({ scope, enabled, target: null, error: false });
    } catch (error: unknown) {
      if (!canChange()) return;
      console.warn("[mobile] Push setting failed", error instanceof Error ? error.name : "unknown");
      const revision = statusRevision.current;
      let enabled: boolean | null = null;
      let identityUnavailable = false;
      let consentUnknown = false;
      try {
        enabled = await readStatus();
        consentUnknown = enabled === null;
      } catch (statusError: unknown) {
        console.warn("[mobile] Push reconciliation unavailable", statusError instanceof Error ? statusError.name : "unknown");
        identityUnavailable = statusError instanceof PushIdentityUnavailableError;
      }
      if (canChange()) {
        if (statusRevision.current === revision) change({ scope, enabled, target: null, error: true, identityUnavailable, consentUnknown });
        else change((value) => ({ ...value, target: null }));
      }
    } finally {
      if (pending.current === scope) {
        pending.current = null;
        if (!canChange() && active()) {
          change((value) => ({ ...value, target: null }));
          if (recovery) await reload(recovery);
        }
      }
    }
  }
  return <DevicePushControls connected={computer.client !== null} current={current}
    toggle={(enabled) => void toggle(enabled)} reload={() => void reload()} />;
}

type PushControlProps = { current: Omit<PushState, "scope">; toggle: (enabled: boolean) => void; reload: () => void };

function DevicePushControls({ connected, current, toggle, reload }: PushControlProps & { connected: boolean }) {
  return <>
    <SettingsSwitchRow card title="Push notifications"
      detail={connected ? "Allow this phone to receive notifications from this computer" : "Connect a computer to enable"}
      value={current.target ?? current.enabled ?? false}
      disabled={!connected || current.enabled === null || current.target !== null}
      onValueChange={(enabled) => void toggle(enabled)} />
    {connected && current.enabled === null && !current.error && !current.consentUnknown ? <>
      <Spacer size="md" /><Text tone="subtle">Checking this computer’s push registration…</Text>
    </> : null}
    {connected && current.consentUnknown ? <>
      <Spacer size="md" /><Text accessibilityRole="alert">Your notification choice for this computer needs confirmation.</Text>
      <Spacer size="md" /><Button label="Enable for this computer" variant="outline" loading={current.target === true}
        disabled={current.target !== null} onPress={() => void toggle(true)} />
      <Spacer size="md" /><Button label="Keep off for this computer" variant="text" loading={current.target === false}
        disabled={current.target !== null} onPress={() => void toggle(false)} />
    </> : null}
    {current.error ? <DevicePushError current={current} toggle={toggle} reload={reload} /> : null}
  </>;
}

function DevicePushError({ current, toggle, reload }: PushControlProps) {
  return <>
      <Spacer size="md" />
      <Text accessibilityRole="alert">{current.consentUnknown
        ? "Couldn’t save this computer’s notification choice. Try again."
        : current.identityUnavailable
        ? "This phone’s push registration is unknown. Enable notifications or check permissions to continue."
        : current.enabled === null
        ? "Couldn’t load this computer’s push registration. Update this computer or try again."
        : "Couldn’t update push notifications. Check notification permissions and try again."}</Text>
      {current.identityUnavailable ? <Button label="Enable for this computer" variant="outline" onPress={() => void toggle(true)} /> : null}
      <Button label="Reload push registration" variant="outline" onPress={() => void reload()} />
      <Button label="Open notification permissions" variant="text" onPress={() => {
        void Linking.openSettings().catch((error: unknown) => {
          console.warn("[mobile] Notification permissions unavailable", error instanceof Error ? error.name : "unknown");
        });
      }} />
  </>;
}
