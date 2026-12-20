import { isMatrixOutlookConsentUrl } from "@matrix-os/contracts";
// Self-contained desktop settings section for third-party integrations.
// Data flows through the gateway proxy routes /api/integrations* (see
// features/integrations/integrations-store.ts). Connect opens the OAuth
// consent URL through the HTTPS-only shell:open-external bridge, then polls
// the sync endpoint with backoff until the account lands; Disconnect asks
// for confirmation first. The renderer only displays name/category/label/
// email/status and public app logos — never tokens or upstream error text.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { hasCompletedIntegrationConnection, parseIntegrationAttemptStatus, isCompletedIntegrationAttempt, type IntegrationAttemptStatus, type AvailableIntegration, type ConnectedIntegration } from "@matrix-os/contracts";
import type { GmailConnectionMethod } from "@matrix-os/contracts/integration-marketplace";
import { fetchGmailConnectionOptions } from "./gmail-connection-request";
import { diagnosticErrorKind } from "../../lib/errors";
import { invoke } from "../../lib/operator";
import { categoryMessage } from "../../../../shared/app-error";
import { RefreshButton } from "../settings/sections/ProvidersSection";
import { useConnection } from "../../stores/connection";
import { captureRuntimeGeneration, isCurrentRuntimeGeneration } from "../../stores/runtime-generation";
import { GITHUB_DEVELOPER_SERVICE_ID, GmailConnectionChoice, useGmailConnectionChoice, IntegrationMarketplace, withGithubDeveloperCatalogEntry, type IntegrationRowPresentation } from "@matrix-os/ui";
import { GithubDeveloperIntegration } from "./GithubDeveloperIntegration";
import { AvailableServiceCard } from "./AvailableServiceCard";
import { ConnectPendingBanner } from "./ConnectPendingBanner";
import { DEFAULT_CONNECT_POLL_INTERVALS_MS, startConnectPoll } from "@matrix-os/ui";
import { DisconnectConfirmDialog } from "./DisconnectConfirmDialog";
import { EmptyCatalogState, ErrorState, LoadingSkeleton, UnavailableState } from "./IntegrationStatusViews";
import { useIntegrations } from "./integrations-store";
import { displayIntegrationName } from "./types";
import { SettingsSectionHeader } from "../settings/sections/section-kit";

const GENERIC_ERROR = categoryMessage("server");
async function readReceipt(api: NonNullable<ReturnType<typeof useConnection.getState>["api"]>, attemptId: string, isCurrent: () => boolean): Promise<IntegrationAttemptStatus> {
  const receipt = parseIntegrationAttemptStatus(await api.get(`/api/integrations/gmail/pipedream/attempts/${attemptId}`));
  if (!receipt || receipt.status === "failed" || receipt.status === "expired") throw new Error("Connection unavailable");
  if (receipt.status === "succeeded" && isCurrent()) await useIntegrations.getState().refresh(api);
  return receipt;
}

function integrationCatalog(available: readonly AvailableIntegration[], connections: readonly ConnectedIntegration[]): AvailableIntegration[] {
  const known = new Set(available.map((service) => service.id));
  const services = [
    ...available,
    ...connections
      .filter((connection) => !known.has(connection.service)
          && !(connection.service === "posthog" && known.has("posthog_oauth")))
      .map((connection) => ({
        id: connection.service,
        name: displayIntegrationName(connection.service),
        category: "other",
      })),
  ];
  return services.sort((left, right) => {
    const leftConnected = connections.some((connection) => connection.service === left.id);
    const rightConnected = connections.some((connection) => connection.service === right.id);
    return Number(rightConnected) - Number(leftConnected);
  });
}

export interface IntegrationsSettingsSectionProps {
  // Test-only hook: override the connect poll backoff schedule.
  pollIntervals?: number[];
  active?: boolean;
}

export function IntegrationsSettingsSection({ pollIntervals, active = true }: IntegrationsSettingsSectionProps = {}) {
  const api = useConnection((s) => s.api);
  const loadGmailOptions = useCallback(() => fetchGmailConnectionOptions(api), [api]);
  const gmailChoice = useGmailConnectionChoice(loadGmailOptions);
  const connectInFlight = useRef(false);
  const available = useIntegrations((s) => s.available);
  const connections = useIntegrations((s) => s.connections);
  const status = useIntegrations((s) => s.status);
  const errorMessage = useIntegrations((s) => s.errorMessage);

  const [connectingService, setConnectingService] = useState<string | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualNote, setManualNote] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const cancelPollRef = useRef<(() => void) | null>(null);
  const consentRef = useRef<{ matrixOwned: boolean; isLanded: () => boolean } | null>(null);
  const connectAttemptRef = useRef(0);
  const receiptRef = useRef<string | null>(null);
  const disconnectAttemptRef = useRef(0);

  useEffect(() => {
    // OAuth work is identity-bound. Invalidate both scheduled and in-flight
    // callbacks before loading the next account/computer's integration state.
    connectAttemptRef.current += 1;
    disconnectAttemptRef.current += 1;
    cancelPollRef.current?.();
    cancelPollRef.current = null;
    consentRef.current = null;
    receiptRef.current = null;
    connectInFlight.current = false;
    setConnectingService(null);
    setManualBusy(false);
    setManualNote(null);
    setConfirmId(null);
    setDisconnectingId(null);
    void useIntegrations.getState().refresh(api);
  }, [api]);

  // Unmount teardown: a live poll must not settle into a gone component.
  useEffect(() => {
    return () => {
      connectAttemptRef.current += 1;
      if (receiptRef.current) useIntegrations.getState().cancelPendingRefresh();
      receiptRef.current = null;
      connectInFlight.current = false;
      cancelPollRef.current?.();
      cancelPollRef.current = null;
    };
  }, []);

  const cancelConnectPoll = (): void => {
    cancelPollRef.current?.();
    cancelPollRef.current = null;
  };

  const settleConnect = (): void => {
    connectAttemptRef.current += 1;
    useIntegrations.getState().cancelPendingRefresh();
    receiptRef.current = null;
    consentRef.current = null;
    connectInFlight.current = false;
    cancelConnectPoll();
    setConnectingService(null);
    setManualBusy(false);
    setManualNote(null);
  };

  const refresh = (): void => {
    void useIntegrations.getState().refresh(api);
  };

  const handleConnect = async (serviceId: string, connectionMethod?: GmailConnectionMethod, connectionId?: string): Promise<void> => {
    if (!api || connectingService || connectInFlight.current) return;
    connectInFlight.current = true;
    const attempt = ++connectAttemptRef.current;
    const runtimeGeneration = captureRuntimeGeneration();
    const isCurrentAttempt = (): boolean =>
      connectAttemptRef.current === attempt && isCurrentRuntimeGeneration(runtimeGeneration);
    setManualNote(null);
    setConnectingService(serviceId);
    const previousConnections = useIntegrations.getState().connections.map(connection => ({ ...connection }));
    const previousAccount = previousConnections.find(connection => connection.id === connectionId);

    receiptRef.current = null;
    let receiptId: string | undefined;
    const url = await useIntegrations.getState().startConnect(serviceId, api, connectionMethod, response => { receiptId = response.attemptId; }, connectionId);
    if (isCurrentAttempt()) receiptRef.current = receiptId ?? null;
    if (isCurrentAttempt()) connectInFlight.current = false;
    if (!isCurrentAttempt()) return;
    if (!url) {
      settleConnect();
      return;
    }
    let matrixOwned = false;
    try {
      if (new URL(url).pathname === "/api/integrations/outlook/oauth/authorize") {
        const preview = await invoke("app:get-preview", {});
        if (!isCurrentAttempt()) return;
        matrixOwned = isMatrixOutlookConsentUrl(serviceId, url, preview?.browserOrigin ?? import.meta.env.VITE_MATRIX_APP_ORIGIN);
        if (!matrixOwned) {
          useIntegrations.getState().showError(GENERIC_ERROR);
          settleConnect();
          return;
        }
      }
      await invoke("shell:open-external", { url });
    } catch (err: unknown) {
      if (!isCurrentAttempt()) return;
      console.warn("[integrations] failed to open consent url:", diagnosticErrorKind(err));
      useIntegrations.getState().showError(GENERIC_ERROR);
      settleConnect();
      return;
    }
    if (!isCurrentAttempt()) return;

    let receipt: IntegrationAttemptStatus = { status: "pending" };
    const isLanded = () => {
      const current = useIntegrations.getState().connections;
      if (receiptId) return isCompletedIntegrationAttempt(receipt, serviceId, current);
      if (!connectionId) return hasCompletedIntegrationConnection(previousConnections, serviceId, current);
      return current.some(connection => connection.service === serviceId && connection.status === "active"
        && connection.id === connectionId && connection.outlookConnection === "matrix"
        && (previousAccount?.outlookConnection !== "matrix"
          || (previousAccount.outlookAuthorizationId ?? previousAccount.connectedAt)
            !== (connection.outlookAuthorizationId ?? connection.connectedAt)));
    };
    consentRef.current = { matrixOwned, isLanded };

    cancelConnectPoll();
    cancelPollRef.current = startConnectPoll({
      intervals: pollIntervals ?? DEFAULT_CONNECT_POLL_INTERVALS_MS,
      tick: async () => {
        if (!isCurrentAttempt()) {
          cancelConnectPoll();
          return;
        }
        if (receiptId) {
          try {
            receipt = await readReceipt(api, receiptId, isCurrentAttempt);
          } catch (error) {
            console.warn("[integrations] Receipt unavailable:", diagnosticErrorKind(error));
            if (!isCurrentAttempt()) return;
            settleConnect();
            useIntegrations.getState().showError(GENERIC_ERROR);
          }
          return;
        }
        const result = await useIntegrations.getState().syncNow(api, serviceId, matrixOwned);
        // A superseded tick means the user changed account/computer; stop
        // polling rather than keep asking on behalf of the previous one.
        if (result === "superseded") cancelConnectPoll();
      },
      isDone: isLanded,
      onSettled: (found) => {
        if (!isCurrentAttempt()) return;
        cancelPollRef.current = null;
        if (found) {
          settleConnect();
          return;
        }
        setManualNote("Still waiting — finish the sign-in in your browser, then select I've connected.");
      },
    });
  };

  const requestConnect = (serviceId: string) => {
    if (connectingService || connectInFlight.current) return;
    if (serviceId === "gmail") gmailChoice.request(method => void handleConnect(serviceId, method));
    else void handleConnect(serviceId);
  };

  const handleManualConfirm = async (): Promise<void> => {
    if (!api || !connectingService || manualBusy) return;
    const attempt = connectAttemptRef.current;
    const runtimeGeneration = captureRuntimeGeneration();
    const isCurrentAttempt = (): boolean =>
      connectAttemptRef.current === attempt && isCurrentRuntimeGeneration(runtimeGeneration);
    setManualBusy(true);
    setManualNote(null);
    try {
      if (receiptRef.current) {
        const receipt = await readReceipt(api, receiptRef.current, isCurrentAttempt);
        if (!isCurrentAttempt()) return;
        if (isCompletedIntegrationAttempt(receipt, connectingService, useIntegrations.getState().connections)) {
          settleConnect();
        } else setManualNote("Not connected yet — finish the sign-in in your browser, then try again.");
        return;
      }
      const consent = consentRef.current;
      if (!consent) return;
      const result = await useIntegrations.getState().syncNow(api, connectingService, consent.matrixOwned);
      if (!isCurrentAttempt()) return;
      const landed = consent.isLanded();
      if (landed) {
        settleConnect();
        return;
      }
      // "superseded" is not a failure: the account/computer changed underneath
      // this click, so showing a red banner would be a lie.
      if (result === "failed") {
        useIntegrations.getState().showError(GENERIC_ERROR);
        return;
      }
      if (result === "superseded") return;
      setManualNote("Not connected yet — finish the sign-in in your browser, then try again.");
    } catch (error) {
      console.warn("[integrations] Receipt unavailable:", diagnosticErrorKind(error));
      if (isCurrentAttempt()) { settleConnect(); useIntegrations.getState().showError(GENERIC_ERROR); }
    } finally {
      if (isCurrentAttempt()) setManualBusy(false);
    }
  };

  const handleCancelConnect = settleConnect;

  const handleDisconnect = async (): Promise<void> => {
    if (!api || !confirmId) return;
    const connectionId = confirmId;
    const attempt = ++disconnectAttemptRef.current;
    const runtimeGeneration = captureRuntimeGeneration();
    setDisconnectingId(connectionId);
    await useIntegrations.getState().disconnect(connectionId, api);
    if (disconnectAttemptRef.current !== attempt
      || !isCurrentRuntimeGeneration(runtimeGeneration)) return;
    setDisconnectingId(null);
    // Close either way: on failure the row stays and the store's generic
    // errorMessage banner explains it (partial-failure safe).
    setConfirmId(null);
  };

  const confirmConnection = connections.find((conn) => conn.id === confirmId) ?? null;
  const connectingName = connectingService
    ? (available.find((service) => service.id === connectingService)?.name ?? connectingService)
    : null;

  const catalogServices = useMemo(() => integrationCatalog(available, connections), [available, connections]);

  function renderCatalog(services: typeof catalogServices, developer?: IntegrationRowPresentation) {
    const entries = developer ? withGithubDeveloperCatalogEntry(services) : services;
    const connectedIds = connections.map(connection => connection.service).filter(id => id !== GITHUB_DEVELOPER_SERVICE_ID);
    if (developer?.ready) connectedIds.push(GITHUB_DEVELOPER_SERVICE_ID);
    if (entries.length === 0) return null;

    return (
      <IntegrationMarketplace services={entries} connectedIds={connectedIds} connectingId={connectingService}
        onConnect={id => { if (id !== GITHUB_DEVELOPER_SERVICE_ID) requestConnect(id); }}
        renderService={service => {
          const isDeveloper = service.id === GITHUB_DEVELOPER_SERVICE_ID;
          return (
            <AvailableServiceCard service={service} connected={connectedIds.includes(service.id)}
              connections={isDeveloper ? [] : connections.filter(connection => connection.service === service.id
                || (service.id === "posthog_oauth" && connection.service === "posthog" && connection.status === "reconnect_required"))}
              connecting={connectingService === service.id}
              disabled={connectingService !== null}
              connectDisabled={connectingService !== null || !available.some(app => app.id === service.id)}
              onConnect={() => { if (!isDeveloper) requestConnect(service.id); }}
              onReconnect={target => void handleConnect(target.service, undefined, target.id)}
              onDisconnect={target => setConfirmId(target.id)}
              presentation={isDeveloper ? developer : undefined} />
          );
        }} />
    );
  }

  function renderBody(developer?: IntegrationRowPresentation): ReactNode {
    const catalogReady = status === "ready";
    let catalogState: ReactNode;
    if (status === "idle" || status === "loading") catalogState = <LoadingSkeleton />;
    else if (status === "unavailable" || status === "previewUnavailable") catalogState = <UnavailableState preview={status === "previewUnavailable"} />;
    else if (status === "error") catalogState = <ErrorState message={errorMessage ?? GENERIC_ERROR} onRetry={refresh} />;
    else if (catalogServices.length === 0) catalogState = <EmptyCatalogState />;

    return (
      <>
        {catalogState}
        {catalogReady && errorMessage ? (
          <p
            data-testid="integrations-error"
            className="mb-4 rounded-lg border px-3 py-2 text-sm"
            style={{ color: "var(--danger-text)", borderColor: "var(--border-subtle)", background: "var(--bg-surface)" }}
          >
            {errorMessage}
          </p>
        ) : null}

        <section>{renderCatalog(catalogReady ? catalogServices : [], developer)}</section>

        {catalogReady && connectingService ? (
          <ConnectPendingBanner
            serviceName={connectingName ?? connectingService}
            manualBusy={manualBusy}
            manualNote={manualNote}
            onConfirm={() => void handleManualConfirm()}
            onCancel={handleCancelConnect}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <SettingsSectionHeader
          className="mb-0"
          title="Connect Apps"
          description="Connect apps to let Matrix work across your tools."
        />
        {status === "ready" ? <RefreshButton onClick={refresh} /> : null}
      </div>

      <GithubDeveloperIntegration active={active}>{renderBody}</GithubDeveloperIntegration>

      <GmailConnectionChoice choice={gmailChoice} />

      <DisconnectConfirmDialog
        connection={confirmConnection}
        disconnecting={disconnectingId !== null}
        onCancel={() => setConfirmId(null)}
        onConfirm={() => void handleDisconnect()}
      />
    </>
  );
}

export default IntegrationsSettingsSection;
