import { useAuth } from "@clerk/clerk-expo";
import { reloadAppAsync } from "expo";
import { type ReactNode, useEffect, useState } from "react";

import { AuthStatusScreen } from "@/components/auth/AuthStatusScreen";
import { StartupLoading } from "@/components/StartupScreen";
import { Button } from "@/components/ui/Button";
import { LockIcon, WifiOffIcon } from "@/components/ui/icons";
import { authenticateBiometric } from "@/lib/auth";

/** How long the session may take to load before the launch says so. */
const SESSION_LOAD_LIMIT_MS = 15_000;

type Lock = "checking" | "open" | "locked" | "unlocking";

function warn(message: string, error: unknown) {
  console.warn(`[mobile] ${message}`, error instanceof Error ? error.name : typeof error);
}

/**
 * Holds the app until the session has loaded and, when Face ID is on, its
 * owner is recognised. Face ID / Touch ID only guards an existing signed-in
 * session -- there is nothing to protect before the user has signed in, so the
 * sign-in screen itself never prompts for biometrics.
 */
export function LaunchGate({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [lock, setLock] = useState<Lock>("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setLock("open");
      return;
    }
    let cancelled = false;
    // react-doctor-disable-next-line react-doctor/no-initialize-state -- intentional: `lock` derives from an async biometric check (authenticateBiometric); there is no synchronous initializer and useSyncExternalStore does not apply to a one-shot promise.
    authenticateBiometric().then(
      (recognised) => { if (!cancelled) setLock(recognised ? "open" : "locked"); },
      (error: unknown) => {
        warn("Biometric check failed", error);
        if (!cancelled) setLock("locked");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, attempt]);

  if (!isLoaded) return <SessionWait />;
  if (lock === "checking") return <StartupLoading />;
  if (lock === "open") return <>{children}</>;
  return (
    <AuthStatusScreen
      testID="launch-locked"
      icon={LockIcon}
      title="Matrix OS is locked"
      body="Unlock it to see your chats and your computer."
      actions={
        <Button
          label="Unlock"
          testID="launch-unlock"
          size="large"
          fullWidth
          loading={lock === "unlocking"}
          onPress={() => {
            setLock("unlocking");
            setAttempt((count) => count + 1);
          }}
        />
      }
    />
  );
}

/**
 * The wait for Clerk. It loads once per start of the app's code and does not
 * try again after a failure, such as a launch without a connection, so the way
 * on is a new start. A session that arrives late still opens the app.
 */
function SessionWait() {
  const [late, setLate] = useState(false);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SESSION_LOAD_LIMIT_MS);
    return () => clearTimeout(timer);
  }, []);

  if (!late) return <StartupLoading />;
  return (
    <AuthStatusScreen
      testID="launch-unreachable"
      icon={WifiOffIcon}
      title="Can’t reach Matrix"
      body="Check your internet connection, then try again."
      actions={
        <Button
          label="Try again"
          testID="launch-restart"
          size="large"
          fullWidth
          loading={restarting}
          onPress={() => {
            setRestarting(true);
            reloadAppAsync("Session did not load").catch((error: unknown) => {
              warn("Restart failed", error);
              setRestarting(false);
            });
          }}
        />
      }
    />
  );
}
