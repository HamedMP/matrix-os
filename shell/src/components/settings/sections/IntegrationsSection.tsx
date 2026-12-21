"use client";

import { canRetryDiscordRefresh, isExpiredDiscordConnection, isGoogleWorkspaceService, isMatrixOAuthAuthorizePath, parseIntegrationConnectResponse, parseIntegrationAttemptStatus, isCompletedIntegrationAttempt, isMatrixOAuthAuthorizeUrl } from "@matrix-os/contracts";
import { FIGMA_DISCONNECT_MESSAGE, FIGMA_DISCONNECT_REQUIRED, FIGMA_SERVICE_ID } from "@matrix-os/contracts/figma-integration";
import { useState, useEffect, useCallback, useRef } from "react";
import { Button } from "@/components/ui/button";
import { getGatewayUrl, getGatewayWs } from "@/lib/gateway";
import { buildAuthenticatedWebSocketUrl } from "@/lib/websocket-auth";
import {
  hasCompletedConnectionForService,
  shouldLogIntegrationWarning,
  IntegrationsUnavailableError,
  INTEGRATIONS_UNAVAILABLE_NOTICE,
  PREVIEW_INTEGRATIONS_UNAVAILABLE_NOTICE,
  type ConnectedService,
} from "./integrations-helpers";
import { GITHUB_DEVELOPER_SERVICE_ID, GmailConnectionChoice, useGmailConnectionChoice, IntegrationMarketplace, withGithubDeveloperCatalogEntry } from "@matrix-os/ui";
import { directIntegrationSyncService, PREVIEW_INTEGRATIONS_UNAVAILABLE_CODE, type GmailConnectionMethod, type IntegrationCatalogItem } from "@matrix-os/contracts/integration-marketplace";
import { ConnectedIntegrationAccounts } from "./ConnectedIntegrationAccounts";
import { GithubDeveloperIntegration } from "./GithubDeveloperIntegration";
import { fetchGmailConnectionOptions } from "./gmail-connection-request";
import { CustomMcpServersPanel } from "./CustomMcpServersPanel";
import { ShellExternalMcpApprovalsSection } from "@/components/ShellExternalMcpApprovalsPill";

const GATEWAY = getGatewayUrl();
const MATRIX_APP_ORIGIN = process.env.NEXT_PUBLIC_MATRIX_APP_URL ?? "https://app.matrix-os.com";

// react-doctor-disable-next-line react-doctor/prefer-useReducer -- the available/connected lists, load/error flags, and the many independent per-action progress flags (connecting, disconnecting, checkingStatus, renaming, etc.) are distinct UI concerns, not a single cohesive state machine; a reducer would not simplify them.
export function IntegrationsSection({ active = true, onOpenGithubDisconnectTerminal }: {
  active?: boolean;
  onOpenGithubDisconnectTerminal?: (sessionId: string) => void;
} = {}) {
  const [available, setAvailable] = useState<IntegrationCatalogItem[]>([]);
  const [connected, setConnected] = useState<ConnectedService[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [appsUnavailable, setAppsUnavailable] = useState<"service" | "preview" | null>(null);
  const [signIn, setSignIn] = useState<{ service: string; stopWaiting?: () => void } | null>(null);
  const connecting = signIn?.service ?? null;
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null);
  const [checkingStatus, setCheckingStatus] = useState<string | null>(null);
  // UI2 fix: rename existing connected accounts. renamingId = the row in
  // edit mode (or null), renameDraft = the in-progress text, savingRename =
  // the row currently mid-PATCH (disables Save while in flight).
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState<string>("");
  const [savingRename, setSavingRename] = useState<string | null>(null);
  const loadGmailOptions = useCallback(() => fetchGmailConnectionOptions(GATEWAY), []);
  const gmailChoice = useGmailConnectionChoice(loadGmailOptions);
  const connectInFlight = useRef(false);
  const connectGeneration = useRef(0);
  const pendingConsent = useRef<{ service: string; finish: () => void } | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // react-doctor-disable-next-line react-doctor/react-compiler-no-manual-memoization -- stable identity is consumed by two useEffect dependency arrays (the mount-load effect and the WebSocket-listener effect); removing useCallback would re-run both effects on every render and reopen the websocket in a loop.
  const loadData = useCallback(async (backgroundSync = true) => {
    // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler bailout on the try/finally needed to clear `loading` on every path; the code is correct and the finalizer must run whether the loads resolve, reject, or throw.
    try {
      const readJson = async (url: string) => {
        const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) {
          const body = response.status === 503 || response.status === 403 ? await response.json() : null;
          if (response.status === 503 && body?.error === "integrations_unavailable") throw new IntegrationsUnavailableError();
          if (response.status === 403 && body?.code === PREVIEW_INTEGRATIONS_UNAVAILABLE_CODE) throw new IntegrationsUnavailableError("preview");
          throw new Error("Integrations unavailable");
        }
        return response.json();
      };
      const [availResult, connResult] = await Promise.allSettled([
        readJson(`${GATEWAY}/api/integrations/available`),
        readJson(`${GATEWAY}/api/integrations`),
      ]);
      const results = [availResult, connResult];
      const unavailable = results.flatMap(result => result.status === "rejected" && result.reason instanceof IntegrationsUnavailableError ? [result.reason.reason] : []);
      setAppsUnavailable(unavailable.includes("preview") ? "preview" : unavailable.includes("service") ? "service" : null);
      setError(results.some(result => result.status === "rejected" && !(result.reason instanceof IntegrationsUnavailableError)) ? "Failed to load integrations" : null);
      for (const result of [availResult, connResult]) {
        if (result.status === "rejected") console.warn("[integrations] Load failed", { errorName: result.reason instanceof Error ? result.reason.name : "UnknownError" });
      }
      if (availResult.status === "fulfilled") {
        const data = availResult.value;
        setAvailable(data.services ?? data);
      }
      if (connResult.status === "fulfilled") {
        const data = connResult.value;
        const connections: ConnectedService[] = data.connections ?? data;
        setConnected(connections);

        // Trigger background sync to pull any Pipedream-side accounts that
        // completed OAuth but whose webhook never reached the gateway (local
        // dev, behind NAT). Previously this only fired when an existing row
        // had a missing email, so a freshly-empty list (just-connected user)
        // never triggered a sync and the UI showed "no integrations" despite
        // Pipedream holding an account. Fire on: (a) empty list, OR (b) any
        // row missing an email.
        const hasMissingEmail = connections.some((c) => !c.account_email && !isExpiredDiscordConnection(c));
        const shouldSync = connections.length === 0 || hasMissingEmail;
        if (backgroundSync && shouldSync) {
          fetch(`${GATEWAY}/api/integrations/sync`, {
            method: "POST",
            signal: AbortSignal.timeout(30_000),
          })
            .then((r) => r.ok ? r.json() : null)
            .then((data) => {
              if (data?.services) setConnected(data.services);
            })
            .catch((err) => {
              console.warn(
                "[integrations] Background sync failed:",
                err instanceof Error ? err.message : err,
              );
            });
        }
      }
      return results.every(result => result.status === "fulfilled");
    } catch (err) {
      setError("Failed to load integrations");
      console.error("Failed to load integrations:", err);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  // Explicit refresh button handler. Unlike loadData, this always issues a
  // sync -- user intent is "pull whatever Pipedream has, I just authorized
  // something." Reuses the same /sync endpoint.
  const [refreshing, setRefreshing] = useState(false);
  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler bailout on the try/finally needed to clear `refreshing` on every path; the code is correct and the finalizer must run whether the sync resolves, rejects, or throws.
    try {
      if (appsUnavailable && !(await loadData(false))) return;
      const res = await fetch(`${GATEWAY}/api/integrations/sync`, {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.services) setConnected(data.services);
      } else {
        setError("Could not refresh connected apps. Try again.");
      }
    } catch (err) {
      if (shouldLogIntegrationWarning(err)) {
        console.warn(
          "[integrations] handleRefresh failed:",
          err instanceof Error ? err.message : err,
        );
      }
      setError("Failed to refresh");
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => {
    // react-doctor-disable-next-line react-hooks-js/set-state-in-effect -- mount load of available + connected integrations from the gateway (external async read); state lands in the awaited fetch results inside loadData, which is the documented allowed pattern.
    loadData();
  }, [loadData]);

  // WebSocket listener for real-time connection updates
  useEffect(() => {
    let ws: WebSocket | null = null;
    let disposed = false;
    void buildAuthenticatedWebSocketUrl("/ws")
      .catch((err: unknown) => {
        console.warn(
          "[integrations] Falling back to unauthenticated websocket URL:",
          err instanceof Error ? err.message : err,
        );
        return getGatewayWs();
      })
      .then((wsUrl) => {
        if (disposed) {
          return;
        }
        try {
          ws = new WebSocket(wsUrl);
          ws.onmessage = (event) => {
            try {
              const msg = JSON.parse(event.data);
              if (msg.type === "integration:connected" || msg.type === "integration:disconnected") {
                loadData();
              }
            } catch (_err: unknown) {
              // not JSON, ignore
            }
          };
          ws.onerror = () => {
            // WebSocket errors are non-fatal; polling fallback handles it
          };
        } catch (_err: unknown) {
          // WebSocket not available, rely on polling during connect
        }
      });
    return () => {
      disposed = true;
      ws?.close();
    };
  }, [loadData]);

  const handleConnect = async (serviceId: string, label?: string, connectionMethod?: GmailConnectionMethod) => {
    if (appsUnavailable === "preview" || connecting || connectInFlight.current) return;
    connectInFlight.current = true;
    const generation = ++connectGeneration.current;
    const isCurrent = () => connectGeneration.current === generation;
    const settleConnect = (message?: string, list?: ConnectedService[]) => {
      if (!isCurrent()) return;
      pendingConsent.current = null;
      connectGeneration.current += 1;
      connectInFlight.current = false;
      if (pollRef.current) clearInterval(pollRef.current);
      if (pollTimeoutRef.current) clearTimeout(pollTimeoutRef.current);
      pollRef.current = null;
      pollTimeoutRef.current = null;
      if (list) setConnected(list);
      if (message) setError(message);
      setSignIn(null);
    };
    pendingConsent.current = { service: serviceId, finish: settleConnect };
    const previousConnections = connected.map(connection => ({ ...connection }));
    let popup: Window | null = null;
    setSignIn({ service: serviceId });
    setError(null);
    try {
      popup = window.open("about:blank", "_blank", "width=600,height=700");
      if (!popup) throw new Error("Consent window blocked");
      const payload: Record<string, string> = { service: serviceId };
      if (label?.trim()) payload.label = label.trim();
      if (serviceId === "gmail" && connectionMethod) payload.connectionMethod = connectionMethod;
      const res = await fetch(`${GATEWAY}/api/integrations/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      if (!isCurrent()) { popup?.close(); return; }
      if (!res.ok) {
        const figmaConflict = serviceId === FIGMA_SERVICE_ID && res.status === 409;
        const body = res.status === 403 || figmaConflict ? await res.json().catch((err: unknown) => {
          console.warn("[integrations] Invalid connect refusal", err instanceof Error ? err.name : "UnknownError");
          return null;
        }) : null;
        if (!isCurrent()) { popup?.close(); return; }
        if (res.status === 403 && body?.code === PREVIEW_INTEGRATIONS_UNAVAILABLE_CODE) {
          setAppsUnavailable("preview");
          settleConnect();
        } else {
          settleConnect(figmaConflict && body?.code === FIGMA_DISCONNECT_REQUIRED
            ? FIGMA_DISCONNECT_MESSAGE : "Could not start connection. Try again.");
        }
        popup?.close();
        return;
      }
      const started = parseIntegrationConnectResponse(await res.json());
      if (!isCurrent()) { popup?.close(); return; }
      if (!started) {
        popup?.close(); settleConnect("Could not start connection. Try again."); return;
      }
      const { url, attemptId } = started;
      const consentUrl = new URL(url);
      if (consentUrl.protocol !== "https:") throw new Error("Invalid consent URL");
      const workspace = isMatrixOAuthAuthorizeUrl(url, serviceId, MATRIX_APP_ORIGIN);
      if (isMatrixOAuthAuthorizePath(consentUrl.pathname) && !workspace) {
        popup.close();
        settleConnect("Could not open sign-in. Allow popups and try again.");
        return;
      }
      if (!popup) throw new Error("Consent window blocked");
      popup.opener = null;
      popup.location.href = consentUrl.href;
      // Closing the consent window may send no callback. Only release this attempt's local wait.
      const canStop = isGoogleWorkspaceService(serviceId) || ["gmail", "linear", "slack", "github", "discord"].includes(serviceId);
      if (workspace && !attemptId && canStop) setSignIn({ service: serviceId, stopWaiting: () => settleConnect() });

      // Clear any existing poll before starting a new one
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
      if (pollTimeoutRef.current) {
        clearTimeout(pollTimeoutRef.current);
        pollTimeoutRef.current = null;
      }
      const directService = directIntegrationSyncService(serviceId);
      const syncPath = directService ? `/api/integrations/sync?service=${directService}` : "/api/integrations/sync";
      // Poll the owner inventory while consent is pending.
      pollRef.current = setInterval(async () => {
        if (!isCurrent()) return;
        try {
          if (attemptId) {
            const receiptResponse = await fetch(`${GATEWAY}/api/integrations/gmail/pipedream/attempts/${attemptId}`, { signal: AbortSignal.timeout(10_000) });
            const receipt = receiptResponse.ok ? parseIntegrationAttemptStatus(await receiptResponse.json()) : null;
            if (!isCurrent()) return;
            if (!receipt || receipt.status === "failed" || receipt.status === "expired") {
              settleConnect("Could not confirm connection. Try connecting again.");
              return;
            }
            if (receipt.status === "pending") return;
            const response = await fetch(`${GATEWAY}/api/integrations`, { signal: AbortSignal.timeout(10_000) });
            if (!response.ok) return;
            const data = await response.json();
            if (!isCurrent()) return;
            const list: ConnectedService[] = data.connections ?? data;
            if (!isCompletedIntegrationAttempt(receipt, serviceId, list.map(item => ({ id: item.id, service: item.service, status: item.status, connectedAt: item.connected_at })))) return;
            settleConnect(undefined, list);
            return;
          }
          const syncRes = await fetch(`${GATEWAY}${workspace ? "/api/integrations" : syncPath}`, {
            method: workspace ? "GET" : "POST",
            signal: AbortSignal.timeout(10_000),
          });
          if (syncRes.ok) {
            const data = await syncRes.json();
            if (!isCurrent()) return;
            const list: ConnectedService[] = workspace ? data.connections ?? data : data.services ?? [];
            const completed = hasCompletedConnectionForService(previousConnections, serviceId, list);
            if (completed) settleConnect(undefined, list);
          }
        } catch (err) {
          if (shouldLogIntegrationWarning(err)) {
            console.warn(
              "[integrations] poll sync error:",
              err instanceof Error ? err.message : err,
            );
          }
        }
      }, 2000);

      // Stop polling after 2 minutes
      pollTimeoutRef.current = setTimeout(() => {
        settleConnect(attemptId ? "Could not confirm connection. Try connecting again." : undefined);
      }, 120_000);
    } catch (err) {
      if (shouldLogIntegrationWarning(err)) {
        console.warn(
          "[integrations] handleConnect failed:",
          err instanceof Error ? err.message : err,
        );
      }
      popup?.close();
      if (!isCurrent()) return;
      settleConnect("Could not open sign-in. Allow popups and try again.");
    } finally {
      if (isCurrent()) connectInFlight.current = false;
    }
  };

  // react-doctor-disable-next-line react-doctor/exhaustive-deps -- unmount-only teardown must clear whichever poll interval/timeout is live at cleanup time; pollRef/pollTimeoutRef are reassigned by handleConnect, so snapshotting them at mount would always capture the initial null and never clear an active poll.
  useEffect(() => {
    return () => {
      pendingConsent.current = null;
      connectGeneration.current += 1;
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
      if (pollTimeoutRef.current) {
        clearTimeout(pollTimeoutRef.current);
        pollTimeoutRef.current = null;
      }
    };
  }, []);

  const handleDisconnect = async (id: string) => {
    const attempt = pendingConsent.current;
    const sameService = connected.some(row => row.id === id && row.service === attempt?.service);
    setDisconnecting(id);
    setConfirmDisconnect(null);
    setError(null);
    // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler bailout on the try/finally needed to clear `disconnecting` on every path; the code is correct and the finalizer must run whether the delete resolves, rejects, or throws.
    try {
      const res = await fetch(`${GATEWAY}/api/integrations/${id}`, {
        method: "DELETE",
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        // A delayed poll can still carry the deleted grant. End only the matching attempt.
        if (attempt && sameService) attempt.finish();
        setConnected((prev) => prev.filter((c) => c.id !== id));
      } else {
        setError("Failed to disconnect service");
      }
    } catch (err) {
      if (shouldLogIntegrationWarning(err)) {
        console.warn(
          "[integrations] handleDisconnect failed:",
          err instanceof Error ? err.message : err,
        );
      }
      setError("Failed to disconnect service");
    } finally {
      setDisconnecting(null);
    }
  };

  // UI2 fix: rename a connected account. Optimistically updates the local
  // list on success so the UI reflects the new label without waiting for a
  // refetch. On failure, reverts and surfaces the error.
  const handleRename = async (id: string) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    setSavingRename(id);
    setError(null);
    // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler bailout on the try/finally needed to clear `savingRename` on every path; the code is correct and the finalizer must run whether the rename resolves, rejects, or throws.
    try {
      const res = await fetch(`${GATEWAY}/api/integrations/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: trimmed }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        setConnected((prev) =>
          prev.map((c) => (c.id === id ? { ...c, account_label: trimmed } : c)),
        );
        setRenamingId(null);
        setRenameDraft("");
      } else {
        setError("Could not rename account. Try again.");
      }
    } catch (err) {
      if (shouldLogIntegrationWarning(err)) {
        console.warn(
          "[integrations] handleRename failed:",
          err instanceof Error ? err.message : err,
        );
      }
      setError("Failed to rename account");
    } finally {
      setSavingRename(null);
    }
  };

  const handleCheckStatus = async (id: string) => {
    setCheckingStatus(id);
    setError(null);
    // react-doctor-disable-next-line react-hooks-js/todo -- React Compiler bailout on the try/finally needed to clear `checkingStatus` on every path; the code is correct and the finalizer must run whether the status check resolves, rejects, or throws.
    try {
      if (connected.some(row => row.id === id && canRetryDiscordRefresh(row))) {
        const result = await fetch(`${GATEWAY}/api/integrations/${id}/refresh`, {
          method: "POST", signal: AbortSignal.timeout(30_000),
        });
        await loadData(false);
        if (!result.ok) setError("Could not verify this account. Try again or reconnect.");
        return;
      }
      const res = await fetch(`${GATEWAY}/api/integrations/${id}/status`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        const data = await res.json();
        setConnected((prev) =>
          prev.map((c) => (c.id === id ? { ...c, status: data.status } : c)),
        );
      } else {
        setError("Failed to check connection status");
      }
    } catch (err) {
      if (shouldLogIntegrationWarning(err)) {
        console.warn(
          "[integrations] handleCheckStatus failed:",
          err instanceof Error ? err.message : err,
        );
      }
      setError("Failed to check connection status");
    } finally {
      setCheckingStatus(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">Connect Apps</h2>
          <p className="text-sm text-muted-foreground mt-1">
            Connect apps to let Matrix work across your tools.
          </p>
        </div>
        {!loading ? <button
          type="button"
          onClick={handleRefresh}
          disabled={refreshing}
          title="Pull latest state from Pipedream. Useful if you just finished OAuth in another tab and don't see the connection yet."
          className="shrink-0 rounded-md border border-border/60 px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:border-border transition-colors disabled:opacity-50"
        >
          {refreshing ? "Refreshing..." : "Refresh"}
        </button> : null}
      </div>

      {signIn?.stopWaiting ? (
        <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-card px-4 py-3 shadow-sm">
          <p role="status" className="text-sm text-muted-foreground">
            Waiting for sign-in. If you canceled, close that window and stop waiting to try again.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={signIn.stopWaiting}>
            Stop waiting
          </Button>
        </div>
      ) : null}

      <GithubDeveloperIntegration active={active} onOpenGithubDisconnectTerminal={onOpenGithubDisconnectTerminal}>
        {developer => {
          const services = withGithubDeveloperCatalogEntry(available);
          const connectedIds = connected.filter(row => !isExpiredDiscordConnection(row)).map(connection => connection.service).filter(id => id !== GITHUB_DEVELOPER_SERVICE_ID);
          if (developer.ready) connectedIds.push(GITHUB_DEVELOPER_SERVICE_ID);
          return (
            <>
              {loading ? <p className="text-sm text-muted-foreground">Loading...</p> : null}
              {!loading && error ? (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">
                  {error}
                </div>
              ) : null}
              {!loading && appsUnavailable ? (
                <p role="status" className="rounded-lg border border-border/60 px-4 py-3 text-sm text-muted-foreground">
                  {appsUnavailable === "preview" ? PREVIEW_INTEGRATIONS_UNAVAILABLE_NOTICE : INTEGRATIONS_UNAVAILABLE_NOTICE}
                </p>
              ) : null}

              {!loading ? <ConnectedIntegrationAccounts {...{ connected, available, renamingId, renameDraft, savingRename, checkingStatus, confirmDisconnect, disconnecting, setRenameDraft, setRenamingId, setConfirmDisconnect, handleRename, handleCheckStatus, handleDisconnect }} /> : null}
              <IntegrationMarketplace services={services} connectedIds={connectedIds} connectingId={connecting} connectDisabled={appsUnavailable === "preview"}
                rowPresentation={service => service.id === GITHUB_DEVELOPER_SERVICE_ID ? developer : undefined}
                onConnect={id => { if (id === "gmail") gmailChoice.request(method => void handleConnect(id, undefined, method)); else if (id !== GITHUB_DEVELOPER_SERVICE_ID) void handleConnect(id); }} />
              {!loading ? <CustomMcpServersPanel connectedApps={connected} appNames={Object.fromEntries(available.map(service => [service.id, service.name]))} /> : null}
              {!loading ? <ShellExternalMcpApprovalsSection /> : null}
            </>
          );
        }}
      </GithubDeveloperIntegration>
      <GmailConnectionChoice choice={gmailChoice} />
    </div>
  );
}
