import "@/lib/hermes-polyfills";
import "@/lib/unistyles";
import { use, useEffect, useLayoutEffect, useMemo, useState, createContext, useCallback, useRef } from "react";
import { Stack, usePathname } from "expo-router";
import { PostHogProvider } from "posthog-react-native";
import { Text } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import * as SplashScreen from "expo-splash-screen";
import * as SecureStore from "expo-secure-store";
import {
  useFonts,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from "@expo-google-fonts/inter";
import {
  JetBrainsMono_400Regular,
  JetBrainsMono_700Bold,
} from "@expo-google-fonts/jetbrains-mono";
import {
  BricolageGrotesque_600SemiBold,
  BricolageGrotesque_700Bold,
} from "@expo-google-fonts/bricolage-grotesque";
import {
  Geist_400Regular,
  Geist_500Medium,
  Geist_600SemiBold,
  Geist_700Bold,
  Geist_800ExtraBold,
} from "@expo-google-fonts/geist";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { ClerkProvider, useAuth } from "@clerk/clerk-expo";
import { QueryClientProvider } from "@tanstack/react-query";
import { GatewayClient } from "@/lib/gateway-client";
import { VisibleNotificationChatProvider } from "@/lib/notifications/visible-chat";
import { CanonicalChatSessionProvider } from "@/lib/canonical-chat-session-context";
import { mobileQueryClient } from "@/lib/query-client";
import { mobileQueryPersistence } from "@/lib/query-cache-persistence";
import { ROOT_SCREEN_OPTIONS } from "@/lib/root-screens";
import { forgetJourneyConnectable } from "@/lib/journey-cache";
import { getSelectedGatewayConnection, isHostedGatewayUrl, type GatewayConnection } from "@/lib/storage";
import { authenticateBiometric } from "@/lib/auth";
import { NativeNotificationSync } from "@/components/NativeNotificationSync";
import { NotificationRouter } from "@/components/NotificationRouter";
import { PushRegistrationSync } from "@/components/PushRegistrationSync";
import { MobileActionResponder } from "@/components/MobileActionResponder";
import { AppStatusBar } from "@/components/AppStatusBar";
import { StartupLoading, StartupScreen } from "@/components/StartupScreen";
import { NativeBuildBoundary } from "@/components/NativeBuildBoundary";
import { startMobileThemeController } from "@/lib/theme-preference";
import { createNotificationChannelsAtStartup } from "@/lib/notification-channels";
import { motion } from "@/lib/theme-v2";
import { useStartupColors } from "@/lib/use-startup-colors";
import { OtaUpdatePrompt } from "@/components/OtaUpdatePrompt";
import { ToastHost } from "@/components/ui/Toast";
import {
  captureScreen,
  getAnalyticsClient,
  identifyUser,
  sanitizeScreenName,
} from "@/lib/analytics";
import { setWs17FlagIdentity } from "@/lib/ws17-flags";

let nativeSplashRegistered = false;
const nativeSplashRegistration = SplashScreen.preventAutoHideAsync()
  .then(() => {
    nativeSplashRegistered = true;
    return true;
  })
  .catch((err: unknown) => {
    console.warn("[mobile] Native splash screen was not registered:", err);
    return false;
  });

// The splash fades out into the startup screen, which draws the same rabbit in
// the same place, instead of cutting away. iOS only; Android keeps its own.
try {
  SplashScreen.setOptions({ fade: true, duration: motion.duration.slow });
} catch (err: unknown) {
  console.warn("[mobile] Native splash fade unavailable:", err instanceof Error ? err.name : "unknown");
}

const clerkPublishableKey =
  process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const tokenCache = {
  async getToken(key: string) {
    return SecureStore.getItemAsync(key);
  },
  async saveToken(key: string, value: string) {
    return SecureStore.setItemAsync(key, value);
  },
};

interface GatewayContextValue {
  client: GatewayClient | null;
  gateway: GatewayConnection | null;
  setGateway: (gw: GatewayConnection) => void;
  unreadCount: number;
  incrementUnread: () => void;
  clearUnread: () => void;
}

const GatewayContext = createContext<GatewayContextValue>({
  client: null,
  gateway: null,
  setGateway: () => {},
  unreadCount: 0,
  incrementUnread: () => {},
  clearUnread: () => {},
});

export function useGateway() {
  return use(GatewayContext);
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    JetBrainsMono_400Regular,
    JetBrainsMono_700Bold,
    BricolageGrotesque_600SemiBold,
    BricolageGrotesque_700Bold,
    Geist_400Regular,
    Geist_500Medium,
    Geist_600SemiBold,
    Geist_700Bold,
    Geist_800ExtraBold,
  });

  useEffect(() => startMobileThemeController(), []);
  useEffect(() => createNotificationChannelsAtStartup(), []);

  // The last session's chats, models and projects are on screen while this
  // launch's requests are still in flight. Clerk has to load before any query
  // can run, which is longer than the read takes.
  useEffect(() => {
    void mobileQueryPersistence.restore();
    return mobileQueryPersistence.start();
  }, []);

  useEffect(() => {
    if (!fontsLoaded) return;

    let cancelled = false;
    nativeSplashRegistration.then((registered) => {
      if (cancelled || (!registered && !nativeSplashRegistered)) return;
      void SplashScreen.hideAsync().catch((err: unknown) => {
        console.warn("[mobile] Native splash screen could not be hidden:", err);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [fontsLoaded]);

  return (
    <>
      {/* Above every screen, launch screens included, and mounted before them:
          a screen that mounts its own status bar later takes precedence. */}
      <AppStatusBar />
      <RootContent fontsLoaded={fontsLoaded} />
    </>
  );
}

function RootContent({ fontsLoaded }: { fontsLoaded: boolean }) {
  if (!fontsLoaded) {
    // Still behind the native splash, and drawn to match it -- see StartupScreen
    // for why the title waits for its font.
    return <StartupScreen showTitle={false} />;
  }

  if (!clerkPublishableKey) {
    return <MissingClerkConfigScreen />;
  }

  return (
    <NativeBuildBoundary>
      <ClerkProvider publishableKey={clerkPublishableKey} tokenCache={tokenCache}>
        <QueryClientProvider client={mobileQueryClient}>
          <AnalyticsProvider>
            <BiometricGate>
              <GatewayShell />
            </BiometricGate>
          </AnalyticsProvider>
        </QueryClientProvider>
      </ClerkProvider>
    </NativeBuildBoundary>
  );
}

// Face ID / Touch ID only guards an existing signed-in session -- there is
// nothing to protect before the user has signed in, so the sign-in screen
// itself never prompts for biometrics.
function BiometricGate({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn } = useAuth();
  const [authenticated, setAuthenticated] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setAuthenticated(true);
      return;
    }
    let cancelled = false;
    // react-doctor-disable-next-line react-doctor/no-initialize-state -- intentional: `authenticated` derives from an async biometric check (authenticateBiometric); there is no synchronous initializer and useSyncExternalStore does not apply to a one-shot promise. Starts undefined and resolves once.
    authenticateBiometric().then((authed) => {
      if (!cancelled) setAuthenticated(authed);
    });
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn]);

  if (!isLoaded || authenticated === undefined) return <StartupLoading />;
  if (!authenticated) return <StartupLoading message="Authenticating…" />;

  return <>{children}</>;
}

// Wraps the app in PostHog's provider when analytics is enabled (key present).
// Screen autocapture is disabled because expo-router does not expose a
// react-navigation ref; screens are tracked manually via <AnalyticsScreenTracker />.
function AnalyticsProvider({ children }: { children: React.ReactNode }) {
  const analyticsClient = useMemo(() => getAnalyticsClient(), []);
  if (!analyticsClient) return <>{children}</>;
  return (
    <PostHogProvider client={analyticsClient} autocapture={{ captureScreens: false, captureTouches: false }}>
      {children}
    </PostHogProvider>
  );
}

// Manual expo-router screen tracking: capture a sanitized route name on every
// navigation. Params/ids are stripped in sanitizeScreenName so no handles,
// thread ids, or slugs reach analytics.
function AnalyticsScreenTracker() {
  const pathname = usePathname();
  useEffect(() => {
    captureScreen(sanitizeScreenName(pathname));
  }, [pathname]);
  return null;
}

function MissingClerkConfigScreen() {
  const startupColors = useStartupColors();
  return (
    <StartupScreen>
      <Text style={[styles.configTitle, { color: startupColors.text }]}>Missing mobile auth config</Text>
      <Text style={[styles.configBody, { color: startupColors.textSubtle }]}>
        Set EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY before starting Expo.
      </Text>
    </StartupScreen>
  );
}

function GatewayShell() {
  const { theme } = useUnistyles();
  const { isLoaded, isSignedIn, getToken, userId } = useAuth();
  const [client, setClient] = useState<GatewayClient | null>(null);
  const [gateway, setGatewayState] = useState<GatewayConnection | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const hostedOwner = isSignedIn ? userId : null;
  const authRef = useRef({ getToken, hostedOwner });
  const connectionKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    authRef.current = { getToken, hostedOwner };
  }, [getToken, hostedOwner]);

  const getScopedToken = useCallback(async () => {
    if (authRef.current.hostedOwner !== hostedOwner) return null;
    const token = await authRef.current.getToken();
    return authRef.current.hostedOwner === hostedOwner ? token : null;
  }, [hostedOwner]);

  // Associate analytics with the Clerk user id (id only) once signed in, then let rollout
  // flags read that person's assignment (never the anonymous or previous account's).
  useEffect(() => {
    if (isSignedIn && userId) identifyUser(userId);
    if (isLoaded) setWs17FlagIdentity(isSignedIn && userId ? userId : "anonymous");
  }, [isLoaded, isSignedIn, userId]);

  // What was kept on disk for the next launch belongs to one user: signing
  // out, or signing in as someone else, removes it.
  useEffect(() => {
    if (!isLoaded) return;
    const signedInUserId = isSignedIn && userId ? userId : null;
    void mobileQueryPersistence.setOwner(signedInUserId);
    if (signedInUserId === null) void forgetJourneyConnectable();
  }, [isLoaded, isSignedIn, userId]);

  const incrementUnread = useCallback(() => {
    setUnreadCount((c) => c + 1);
  }, []);

  const clearUnread = useCallback(() => {
    setUnreadCount(0);
  }, []);

  // Chat uses the canonical event stream. The terminal and notification
  // features manage their own socket lifecycles for this client.
  const setGateway = useCallback((gw: GatewayConnection) => {
    const nextKey = JSON.stringify([gw.url, gw.token ?? hostedOwner]);
    if (connectionKeyRef.current === nextKey) return;
    connectionKeyRef.current = nextKey;
    // Hosted computers carry no stored credential: authenticate with the live
    // Clerk token provider, mirroring the mount path. Self-hosted gateways
    // keep their session credential.
    const newClient = new GatewayClient(gw.url, gw.token ?? getScopedToken);
    setClient(newClient);
    setGatewayState(gw);
  }, [getScopedToken, hostedOwner]);

  useEffect(() => {
    if (!isLoaded) return;

    let cancelled = false;

    async function selectGatewayClient() {
      const selectedGateway = await getSelectedGatewayConnection();
      if (cancelled) return;

      if (!isSignedIn) {
        if (!isHostedGatewayUrl(selectedGateway.url) && selectedGateway.token) {
          const nextKey = JSON.stringify([selectedGateway.url, selectedGateway.token]);
          if (connectionKeyRef.current === nextKey) return;
          connectionKeyRef.current = nextKey;

          setClient(new GatewayClient(selectedGateway.url, selectedGateway.token));
          setGatewayState(selectedGateway);
          return;
        }

        if (connectionKeyRef.current === null) return;
        connectionKeyRef.current = null;
        setClient(null);
        setGatewayState(null);
        return;
      }

      const token = await getScopedToken();
      if (cancelled) return;
      if (!token) {
        connectionKeyRef.current = null;
        setClient(null);
        setGatewayState(null);
        console.warn("[mobile] Clerk is signed in but no session token was available for Matrix OS");
        return;
      }

      const authenticatedGateway: GatewayConnection = {
        ...selectedGateway,
        token: selectedGateway.token ?? token,
      };
      const nextKey = JSON.stringify([authenticatedGateway.url, selectedGateway.token ?? hostedOwner]);
      if (connectionKeyRef.current === nextKey) return;
      connectionKeyRef.current = nextKey;

      setClient(new GatewayClient(authenticatedGateway.url, selectedGateway.token ?? getScopedToken));
      setGatewayState(authenticatedGateway);
    }

    selectGatewayClient();

    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, getScopedToken, hostedOwner]);

  const contextValue = useMemo<GatewayContextValue>(
    () => ({ client, gateway, setGateway, unreadCount, incrementUnread, clearUnread }),
    [client, gateway, setGateway, unreadCount, incrementUnread, clearUnread],
  );

  return (
    <GestureHandlerRootView style={styles.flex}>
      {/* Lets screens follow the keyboard frame by frame on both platforms.
          The app is edge to edge, so the provider keeps the status and
          navigation bars translucent by itself. */}
      <KeyboardProvider>
        <GatewayContext.Provider value={contextValue}>
          <VisibleNotificationChatProvider>
            <CanonicalChatSessionProvider>
              <Stack
                screenOptions={{
                  headerStyle: { backgroundColor: theme.colors.background },
                  headerTintColor: theme.colors.foreground,
                  headerTitleStyle: { fontFamily: theme.fonts.sansSemiBold },
                  contentStyle: { backgroundColor: theme.colors.background },
                }}
              >
                {/* How each one comes and goes is in lib/root-screens. */}
                <Stack.Screen name="index" options={ROOT_SCREEN_OPTIONS.index} />
                <Stack.Screen name="(drawer)" options={ROOT_SCREEN_OPTIONS["(drawer)"]} />
                <Stack.Screen name="(studio)" options={ROOT_SCREEN_OPTIONS["(studio)"]} />
                <Stack.Screen name="file-browser" options={ROOT_SCREEN_OPTIONS["file-browser"]} />
                <Stack.Screen name="terminal-session" options={ROOT_SCREEN_OPTIONS["terminal-session"]} />
                <Stack.Screen name="app-preview" options={ROOT_SCREEN_OPTIONS["app-preview"]} />
                <Stack.Screen name="integrations-installed" options={ROOT_SCREEN_OPTIONS["integrations-installed"]} />
                <Stack.Screen name="integration-detail" options={ROOT_SCREEN_OPTIONS["integration-detail"]} />
                <Stack.Screen name="settings-detail" options={ROOT_SCREEN_OPTIONS["settings-detail"]} />
                <Stack.Screen name="sign-in" options={ROOT_SCREEN_OPTIONS["sign-in"]} />
                <Stack.Screen
                  name="sign-in-computer"
                  options={{
                    title: "Sign in with computer URL",
                    presentation: "modal",
                    headerStyle: { backgroundColor: theme.v2.appColors.canvas },
                    headerTintColor: theme.v2.appColors.ink,
                  }}
                />
              </Stack>
              <ToastHost />
              <NotificationRouter connected={gateway !== null} selectedGatewayUrl={gateway?.url} setGateway={setGateway} />
              <PushRegistrationSync />
              <MobileActionResponder />
              <NativeNotificationSync />
              <OtaUpdatePrompt />
              <AnalyticsScreenTracker />
            </CanonicalChatSessionProvider>
          </VisibleNotificationChatProvider>
        </GatewayContext.Provider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create((theme) => ({
  flex: {
    flex: 1,
  },
  configTitle: {
    fontFamily: theme.fonts.sansSemiBold,
    fontSize: 16,
    marginTop: 16,
  },
  configBody: {
    fontFamily: theme.fonts.sans,
    fontSize: 14,
    marginTop: 8,
    maxWidth: 300,
    textAlign: "center",
  },
}));
