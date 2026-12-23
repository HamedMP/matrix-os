import { Fragment, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { buildIntegrationSections, groupPostHogMarketplaceEntries, integrationDescription, integrationAuthType, POSTHOG_OAUTH_SERVICE_ID } from "@matrix-os/contracts/integration-marketplace";
import { IntegrationLogo } from "@/components/integrations/IntegrationLogo";
import { SearchField, ListRow, ListRowSkeletonStack, ListRowStack } from "@/components/shell/Controls";
import { Spacer } from "@/components/ui";
import type { IntegrationService, ConnectedIntegration } from "@/lib/requests";

export function ConnectAppsCatalog({ available, connected, isPending, isError, connectionError, connectingId, connectDisabled, onConnect }: {
  available: readonly IntegrationService[];
  connected: readonly ConnectedIntegration[];
  isPending: boolean;
  isError: boolean;
  connectionError: string | null;
  connectingId: string | null;
  connectDisabled: boolean;
  onConnect(service: IntegrationService): void;
}) {
  const { theme } = useUnistyles();
  const [query, setQuery] = useState("");
  const [oauthOnly, setOauthOnly] = useState(false);
  const [expandedSections, setExpandedSections] = useState<ReadonlySet<string>>(() => new Set());
  const [connectedOnly, setConnectedOnly] = useState(false);
  const [showPostHogApiKey, setShowPostHogApiKey] = useState(false);
  const connectedIds = connected.map(connection => connection.service);
  const connectedServices = new Set(connectedIds);
  const catalog = groupPostHogMarketplaceEntries(available, connectedIds);
  const catalogSections = buildIntegrationSections(catalog.services, {
    query, oauthOnly, connectedOnly, connectedIds: oauthOnly && catalog.postHogApiKey ? connectedIds : catalog.connectedIds,
    postHogApiKey: catalog.postHogApiKey,
  });
  function renderService(service: IntegrationService) {
    const auth = integrationAuthType(service);
    const authLabel = auth === "keys" ? "API key required" : auth === "oauth" ? "Sign in securely" : "Connect your account";
    const connecting = connectingId === service.id;
    return (
      <ListRow title={service.name} detail={`${integrationDescription(service)} · ${authLabel}`}
        leading={<IntegrationLogo service={service} />}
        action={<View style={styles.filter}>
          {connecting ? <ActivityIndicator color={theme.v2.appColors.muted} size="small" testID={`integration-connect-spinner-${service.id}`} />
            : <Text style={styles.statusText}>{connectedServices.has(service.id) ? "Add account" : "Connect"}</Text>}
        </View>}
        accessibilityLabel={`Connect ${service.name} integration`} onPress={connectDisabled ? undefined : () => onConnect(service)} />
    );
  }

  return (
    <>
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
                {!query.trim() && !connectedOnly && !oauthOnly && !expandedSections.has(section.title) && section.services.length > 4 ? <Pressable accessibilityRole="button" accessibilityLabel={`View all ${section.title} apps`} onPress={() => setExpandedSections(previous => new Set([...previous, section.title]))}><Text style={styles.statusText}>View all</Text></Pressable> : null}
              </View>
              <Spacer size="md" />
              <ListRowStack>
                {(query.trim() || connectedOnly || oauthOnly || expandedSections.has(section.title) ? section.services : section.services.slice(0, 4)).map(service => {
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
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  filter: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: theme.v2.appColors.surface },
  advancedOptions: { marginLeft: 16, gap: 8 },
  advancedButton: { alignSelf: "flex-start" },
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
}));
