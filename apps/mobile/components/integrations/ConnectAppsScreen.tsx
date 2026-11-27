import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Pressable,
  Text,
  View,
} from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import { useFocusEffect, useRouter } from "expo-router";

import { hasCompletedIntegrationConnection, isCompletedIntegrationAttempt, type IntegrationConnectionSnapshot } from "@matrix-os/contracts";
import { buildIntegrationSections, groupPostHogMarketplaceEntries, integrationDescription, integrationAuthType, POSTHOG_OAUTH_SERVICE_ID, type GmailConnectionMethod } from "@matrix-os/contracts/integration-marketplace";
import GithubIcon from "@hugeicons/core-free-icons/GithubIcon";
import { SettingsRow } from "@/components/settings/SettingsSurface";
import { GmailConnectionChoice, type GmailChoiceState } from "@/components/integrations/GmailConnectionChoice";
import { IntegrationLogo } from "@/components/integrations/IntegrationLogo";
import {
  SearchField,
  ListRow,
  ListRowSkeletonStack,
  ListRowStack,
} from "@/components/shell/Controls";
import { Page } from "@/components/shell/Page";
import { Icon, Spacer } from "@/components/ui";
import { noteConnectAppsSignIn, type ConnectAppsOrigin } from "@/lib/connect-apps-return";
import { useComputerIntegrations } from "@/lib/queries/use-computer-integrations";
import type { IntegrationService } from "@/lib/requests";
import { usePullToRefresh } from "@/lib/use-pull-to-refresh";

interface ConnectAppsScreenProps {
  /** Settings' header names the screen there; the Apps tab has none, so the screen carries its own heading. */
  openedFrom: ConnectAppsOrigin;
}

/** Connect Apps: the apps Matrix can work with, and the accounts already connected. Opened from Apps and from Settings. */
export function ConnectAppsScreen({ openedFrom }: ConnectAppsScreenProps) {
  const [query, setQuery] = useState("");
  const [oauthOnly, setOauthOnly] = useState(false);
  const [expandedSections, setExpandedSections] = useState<string[]>([]);
  const [connectedOnly, setConnectedOnly] = useState(false);
  const [showPostHogApiKey, setShowPostHogApiKey] = useState(false);
  const router = useRouter();
  const { theme } = useUnistyles();
  const {
    connectionContextKey,
    available,
    connected,
    isPending,
    isError,
    startConnection,
    gmailConnectionOptions,
    readConnectionAttempt,
    syncConnections,
    connectingServiceId: startingServiceId,
    refresh,
  } = useComputerIntegrations();
  const pullToRefresh = usePullToRefresh(refresh);
  const [connectingServiceId, setConnectingServiceId] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const previousConnections = useRef<IntegrationConnectionSnapshot[]>([]);
  const syncConnectionsRef = useRef(syncConnections);
  const syncInFlight = useRef(false);
  const connectInFlight = useRef(false);
  const [gmailChoice, setGmailChoice] = useState<GmailChoiceState | null>(null);
  const gmailAttempt = useRef(0);
  const receiptId = useRef<string | null>(null);
  const receiptReader = useRef(readConnectionAttempt);
  const refreshRef = useRef(refresh);
  const connectedRef = useRef(connected);
  useEffect(() => {
    receiptReader.current = readConnectionAttempt;
    refreshRef.current = refresh;
    connectedRef.current = connected;
  }, [readConnectionAttempt, refresh, connected]);
  useEffect(() => {
    gmailAttempt.current += 1;
    receiptId.current = null;
    connectInFlight.current = false;
    setGmailChoice(null);
    setConnectingServiceId(null);
    return () => { gmailAttempt.current += 1; };
  }, [connectionContextKey]);
  syncConnectionsRef.current = syncConnections;
  const servicesById = new Map(available.map((service) => [service.id, service]));
  const connectedIds = connected.map(connection => connection.service);
  const connectedServices = new Set(connectedIds);
  const catalog = groupPostHogMarketplaceEntries(available, connectedIds);
  const catalogSections = buildIntegrationSections(catalog.services, {
    query, oauthOnly, connectedOnly, connectedIds: oauthOnly ? connectedIds : catalog.connectedIds,
    postHogApiKey: catalog.postHogApiKey,
  });
  const connectedLabel = isPending
    ? "Loading connected accounts…"
    : `${connected.length} connected ${connected.length === 1 ? "account" : "accounts"}`;

  const connectIntegration = async (service: IntegrationService, connectionMethod?: GmailConnectionMethod) => {
    if (connectingServiceId || startingServiceId || connectInFlight.current) return;
    connectInFlight.current = true;
    const attempt = ++gmailAttempt.current;
    setConnectionError(null);
    previousConnections.current = connected.map(connection => ({ ...connection }));
    try {
      receiptId.current = null;
      const url = await (service.id === "gmail" ? startConnection(service.id, { ...(connectionMethod ? { connectionMethod } : {}),
        onAttempt: id => { if (gmailAttempt.current === attempt) receiptId.current = id; },
      }) : startConnection(service.id));
      if (gmailAttempt.current !== attempt) return;
      setConnectingServiceId(service.id);
      noteConnectAppsSignIn(openedFrom);
      await Linking.openURL(url);
    } catch (error: unknown) {
      console.warn("[integrations] Connection unavailable:", error instanceof Error ? error.name : "UnknownError");
      if (gmailAttempt.current !== attempt) return;
      setConnectingServiceId(null);
      setConnectionError("Could not start connection. Try again.");
    } finally {
      if (gmailAttempt.current === attempt) connectInFlight.current = false;
    }
  };

  const cancelGmailChoice = () => {
    gmailAttempt.current += 1;
    receiptId.current = null;
    connectInFlight.current = false;
    setGmailChoice(null);
  };
  const requestConnection = async (service: IntegrationService) => {
    if (service.id !== "gmail") return connectIntegration(service);
    if (connectingServiceId || startingServiceId || connectInFlight.current) return;
    const attempt = ++gmailAttempt.current;
    connectInFlight.current = true;
    setGmailChoice({ loading: true, error: false, options: null });
    try {
      const options = await gmailConnectionOptions();
      if (gmailAttempt.current !== attempt) return;
      connectInFlight.current = false;
      if (options.methods.length === 1 && options.methods[0] === "pipedream") {
        setGmailChoice(null);
        await connectIntegration(service, "pipedream");
      } else setGmailChoice({ loading: false, error: false, options });
    } catch (error: unknown) {
      console.warn("[integrations] Gmail connection options unavailable:", error instanceof Error ? error.name : "UnknownError");
      if (gmailAttempt.current === attempt) setGmailChoice({ loading: false, error: true, options: null });
    } finally {
      if (gmailAttempt.current === attempt) connectInFlight.current = false;
    }
  };

  useFocusEffect(
    useCallback(() => {
      void Promise.resolve().then(() => syncConnectionsRef.current()).catch((error: unknown) => {
        // Best-effort reconciliation also covers a remount caused by the deep link.
        console.warn("[mobile] integrations focus sync failed", error instanceof Error ? error.name : "unknown");
      });
    }, []),
  );

  useEffect(() => {
    if (!connectingServiceId || receiptId.current) return;
    const connectedAfterStart = hasCompletedIntegrationConnection(
      previousConnections.current, connectingServiceId, connected,
    );
    if (connectedAfterStart) setConnectingServiceId(null);
  }, [connected, connectingServiceId]);

  useEffect(() => {
    if (!connectingServiceId) return;
    let cancelled = false;
    const attempt = gmailAttempt.current;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    const sync = async () => {
      if (cancelled || syncInFlight.current || AppState.currentState !== "active") return;
      syncInFlight.current = true;
      try {
        if (receiptId.current) {
          const receipt = await receiptReader.current(receiptId.current);
          if (cancelled || gmailAttempt.current !== attempt) return;
          if (receipt.status === "failed" || receipt.status === "expired") throw new Error("Connection unavailable");
          if (receipt.status === "succeeded") {
            await refreshRef.current();
            if (!cancelled && gmailAttempt.current === attempt && isCompletedIntegrationAttempt(receipt, connectingServiceId, connectedRef.current)) setConnectingServiceId(null);
          }
        } else await syncConnectionsRef.current();
      } catch (error: unknown) {
        // The next poll retries; a delayed provider account is expected during OAuth.
        console.warn("[mobile] integrations poll sync failed", error instanceof Error ? error.name : "unknown");
        if (receiptId.current && !cancelled && gmailAttempt.current === attempt) {
          setConnectingServiceId(null); setConnectionError("Could not confirm connection. Try connecting again.");
        }
      } finally {
        syncInFlight.current = false;
      }
    };
    const schedulePoll = () => {
      pollTimer = setTimeout(async () => {
        await sync();
        if (!cancelled) schedulePoll();
      }, 2_000);
    };
    const appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void sync();
    });
    const timeout = setTimeout(() => {
      if (cancelled || gmailAttempt.current !== attempt) return;
      if (receiptId.current) setConnectionError("Could not confirm connection. Try connecting again.");
      setConnectingServiceId(null);
    }, 120_000);
    schedulePoll();

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
      clearTimeout(timeout);
      appStateSubscription.remove();
    };
  }, [connectingServiceId]);

  function renderService(service: IntegrationService) {
    const auth = integrationAuthType(service);
    const authLabel = auth === "keys" ? "API key required" : auth === "oauth" ? "Sign in securely" : "Connect your account";
    const connecting = startingServiceId === service.id || connectingServiceId === service.id;
    return (
      <ListRow title={service.name} detail={`${integrationDescription(service)} · ${authLabel}`}
        leading={<IntegrationLogo service={service} />}
        action={<View style={styles.filter}>
          {connecting ? <ActivityIndicator color={theme.v2.appColors.muted} size="small" testID={`integration-connect-spinner-${service.id}`} />
            : <Text style={styles.statusText}>{connectedServices.has(service.id) ? "Add account" : "Connect"}</Text>}
        </View>}
        accessibilityLabel={`Connect ${service.name} integration`} onPress={startingServiceId || connectingServiceId || gmailChoice ? undefined : () => void requestConnection(service)} />
    );
  }

  return (
    <Page
      title={openedFrom === "apps" ? "Connect Apps" : undefined}
      subtitle={openedFrom === "apps" ? "Connect apps to let Matrix work across your tools" : undefined}
      refreshing={pullToRefresh.refreshing}
      onRefresh={pullToRefresh.onRefresh}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="View installed integrations"
        onPress={() => router.push("/integrations-installed" as never)}
        style={({ pressed }) => [styles.installedCard, pressed && styles.pressed]}
      >
        <Spacer size="lg" />
        <View>
          <Text style={styles.cardEyebrow}>Connected apps</Text>
          <Spacer size="xs" />
          <Text style={styles.cardTitle}>{connectedLabel}</Text>
        </View>
        <Spacer size="lg" />
        <View style={styles.installedRow}>
          <View style={styles.iconStack}>
            {connected.slice(0, 4).map((connection, index) => {
              const service = servicesById.get(connection.service) ?? fallbackService(connection.service);
              return (
                <View key={connection.id} style={index === 0 ? undefined : styles.stackedIcon}>
                  <IntegrationLogo service={service} compact />
                </View>
              );
            })}
          </View>
          <Icon icon={ArrowRight01Icon} size={20} color={theme.v2.appColors.ink} />
        </View>
        <Spacer size="lg" />
      </Pressable>

      <Spacer size="lg" />
      <SettingsRow card title="GitHub Developer" detail="Private repositories, SSH, and commit identity"
        icon={GithubIcon} onPress={() => router.push("/settings-detail/developer-access" as never)} />
      <Spacer size="2xl" />
      <SearchField placeholder="Search apps" value={query} onChangeText={setQuery} />
      <Spacer size="md" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityState={{ selected: !connectedOnly }} onPress={() => setConnectedOnly(false)} style={styles.filter}><Text style={styles.statusText}>All apps</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityState={{ selected: connectedOnly }} onPress={() => setConnectedOnly(true)} style={styles.filter}><Text style={styles.statusText}>Connected</Text></Pressable>
        <Pressable accessibilityRole="checkbox" accessibilityLabel="Sign in without API keys" accessibilityState={{ checked: oauthOnly }} onPress={() => setOauthOnly(value => !value)} style={styles.filter}><Text style={styles.statusText}>{oauthOnly ? "✓ " : ""}Sign in without API keys</Text></Pressable>
      </View>
      <Spacer size="md" />
      {isPending ? <ListRowSkeletonStack testID="integration-row-skeleton" /> : null}
      {isError ? <Text style={styles.statusText}>Integrations unavailable. Try again.</Text> : null}
      {connectionError ? (
        <>
          <Text style={styles.errorText}>{connectionError}</Text>
          <Spacer size="md" />
        </>
      ) : null}
      {!isPending && !isError && available.length === 0 ? (
        <Text style={styles.statusText}>No integrations available.</Text>
      ) : null}
      {!isPending && !isError && available.length > 0 ? (
        <View>
          {catalogSections.map(section => (
            <View key={section.title}>
              <Spacer size="xl" />
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={styles.sectionLabel}>{section.title}</Text>
                {!query.trim() && !connectedOnly && !oauthOnly && !expandedSections.includes(section.title) && section.services.length > 4 ? <Pressable accessibilityRole="button" accessibilityLabel={`View all ${section.title} apps`} onPress={() => setExpandedSections(previous => [...previous, section.title])}><Text style={styles.statusText}>View all</Text></Pressable> : null}
              </View>
              <Spacer size="md" />
              <ListRowStack>
                {(query.trim() || connectedOnly || oauthOnly || expandedSections.includes(section.title) ? section.services : section.services.slice(0, 4)).map(service => {
                  const apiKey = service.id === POSTHOG_OAUTH_SERVICE_ID && !oauthOnly ? catalog.postHogApiKey : undefined;
                  if (!apiKey) return <Fragment key={service.id}>{renderService(service)}</Fragment>;
                  return (
                    <View key={service.id}>
                      {renderService(service)}
                      <View style={styles.advancedOptions}>
                        <Pressable accessibilityRole="button" accessibilityLabel="Advanced options for PostHog"
                          accessibilityState={{ expanded: showPostHogApiKey }} onPress={() => setShowPostHogApiKey(open => !open)}
                          style={[styles.filter, styles.advancedButton]}>
                          <Text style={styles.statusText}>{connectedServices.has(apiKey.id) ? "Advanced options · API key connected" : "Advanced options"}</Text>
                        </Pressable>
                        {showPostHogApiKey ? renderService(apiKey) : null}
                      </View>
                    </View>
                  );
                })}
              </ListRowStack>
            </View>
          ))}
          {catalogSections.length === 0 ? <Text style={styles.statusText}>No integrations found. Try another search or change the filters.</Text> : null}
        </View>
      ) : null}
      <GmailConnectionChoice choice={gmailChoice} onCancel={cancelGmailChoice}
        onRetry={() => { const service = available.find(item => item.id === "gmail"); if (service) void requestConnection(service); }}
        onChoose={method => {
          const service = available.find(item => item.id === "gmail");
          if (!service || gmailChoice?.loading || gmailChoice?.error || !gmailChoice?.options?.methods.includes(method)) return;
          setGmailChoice(null);
          void connectIntegration(service, method);
        }} />
    </Page>
  );
}

function fallbackService(id: string): IntegrationService {
  return { id, name: titleCase(id.replaceAll("_", " ")), category: "developer", icon: "puzzle" };
}

function titleCase(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

const styles = StyleSheet.create((theme) => ({
  filter: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: theme.v2.appColors.surface },
  advancedOptions: { marginLeft: 16, gap: 8 },
  advancedButton: { alignSelf: "flex-start" },
  installedCard: {
    borderWidth: 1,
    borderColor: theme.v2.appColors.line,
    borderRadius: 20,
    paddingHorizontal: 17,
    backgroundColor: theme.v2.appColors.surface,
  },
  cardEyebrow: {
    fontFamily: theme.v2.fonts.semibold,
    fontSize: 11,
    letterSpacing: 1.2,
    color: theme.v2.appColors.muted,
  },
  cardTitle: {
    fontFamily: theme.v2.fonts.display,
    fontSize: 20,
    color: theme.v2.appColors.ink,
  },
  installedRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  iconStack: {
    flexDirection: "row",
  },
  stackedIcon: {
    marginLeft: -7,
  },
  sectionLabel: {
    fontFamily: theme.v2.fonts.semibold,
    fontSize: 11,
    letterSpacing: 1.1,
    color: theme.v2.appColors.muted,
  },
  statusText: {
    fontFamily: theme.v2.fonts.body,
    fontSize: 14,
    color: theme.v2.appColors.muted,
  },
  errorText: {
    fontFamily: theme.v2.fonts.body,
    fontSize: 14,
    color: theme.v2.palette.coral[600],
  },
  pressed: {
    opacity: 0.7,
  },
}));
