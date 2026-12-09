import type { ProviderSettingsSnapshot } from "@matrix-os/contracts";
import { hasConfiguredConnection, resolveHarnessConnection, isNativeAccountSource } from "./harness-connection.js";
import { resolvedWorkflowRowStatus } from "./workflow-row-status.js";
import { usageLines } from "./utils.js";
import { managedConnectionCapability } from "./managed-connection-capability.js";
import type { ProviderWorkflowClient, ProviderWorkflowUICapability } from "./types.js";
import { LocalChatgptSubscription } from "./LocalChatgptSubscription.js";
import type { LocalChatgptPlanClient } from "./local-chatgpt-plan-client.js";
import { MatrixAnthropicConnectionCard } from "./MatrixAnthropicConnectionCard.js";
import type { MatrixAnthropicConnectionClient } from "./matrix-anthropic-connection-client.js";

import type { ReportAccountTarget } from "./studio-account-target.js";

type Props = {
  accountRefs?: {
    chatgpt: ReportAccountTarget;
    anthropic: ReportAccountTarget;
    openai: ReportAccountTarget;
  };
  snapshot: ProviderSettingsSnapshot;
  capabilities: readonly ProviderWorkflowUICapability[];
  client?: ProviderWorkflowClient;
  localChatgptClient?: LocalChatgptPlanClient;
  matrixAnthropicClient?: MatrixAnthropicConnectionClient;
  localChatgptRefreshRevision?: number;
  operationIds: Readonly<Record<string, string>>;
  workflowStatus: Readonly<Record<string, string>>;
  forbidden: boolean;
  disabled: boolean;
  onOpen: (id: string, kind: "codex" | "claude") => void;
  onRefresh: () => void;
  onLocalChatgptChanged?: () => void;
};

/** Personal Matrix connections retain their own payment and execution authority. */
export function YourSubscriptions({accountRefs, snapshot, capabilities, client, localChatgptClient, matrixAnthropicClient, localChatgptRefreshRevision, operationIds, workflowStatus, forbidden, disabled, onOpen, onRefresh, onLocalChatgptChanged}: Props) {
  const title = matrixAnthropicClient ? "Your connections" : "Your subscriptions";
  return <section className="matrix-ap-subscriptions" aria-label={title}>
    <h3>{title}</h3>
    <p className="matrix-ap-help">{matrixAnthropicClient ? "ChatGPT sign-in or API keys."
      : "Subscriptions are billed separately from Matrix AI credit."}</p>
    <div className="matrix-ap-subscription-list">
      <LocalChatgptSubscription actionRef={accountRefs?.chatgpt} client={localChatgptClient} refreshRevision={localChatgptRefreshRevision} disabled={disabled} readOnly={forbidden || snapshot.access.mode === "read_only"} onChanged={onLocalChatgptChanged ?? onRefresh}/>
      {client?.matrixOpenAi ? <MatrixAnthropicConnectionCard actionRef={accountRefs?.openai} provider="openai" client={client.matrixOpenAi} initialStatus={snapshot.matrixOpenAiConnection ?? null} refreshRevision={localChatgptRefreshRevision}
        pageShowsReadOnlyNotice={snapshot.access.mode === "read_only"} disabled={disabled} readOnly={forbidden || snapshot.access.mode === "read_only"} onChanged={onRefresh}/> : null}
      {matrixAnthropicClient ? <MatrixAnthropicConnectionCard actionRef={accountRefs?.anthropic} client={matrixAnthropicClient} initialStatus={snapshot.matrixAnthropicConnection ?? null} refreshRevision={localChatgptRefreshRevision}
        pageShowsReadOnlyNotice={snapshot.access.mode === "read_only"} disabled={disabled} readOnly={forbidden || snapshot.access.mode === "read_only"} onChanged={onRefresh}/> : null}
      {(["codex"] as const).flatMap(kind => {
        // Native Codex key/account shortcuts remain a separate route. Never
        // substitute that account for an explicit local subscription connection.
        if (localChatgptClient || matrixAnthropicClient) return [];
        const saved = snapshot.harnesses.filter(item => item.harness === kind);
        const inventory = saved.length ? [] : capabilities.filter(item => item.harness === kind);
        const targets = [...saved.map(harness => ({id: harness.id, harness, capability: capabilities.find(item => item.harnessInstanceId === harness.id)})),
          ...inventory.map(capability => ({id: capability.harnessInstanceId, harness: undefined, capability}))];
        const name = "Codex";
        const nativeName = "Codex";
        const rows = targets.length ? targets : [{id: kind, harness: undefined, capability: undefined}];
        return rows.map(({id, harness, capability: advertisedCapability}) => {
          const capability = advertisedCapability ? managedConnectionCapability(advertisedCapability) : undefined;
          const {account: routeAccount, source: routeSource} = harness ? resolveHarnessConnection(harness, snapshot.accounts, snapshot.accessSources) : {account: undefined, source: undefined};
          const nativeSource = isNativeAccountSource(kind, routeSource, routeAccount);
          const account = nativeSource ? routeAccount : undefined;
          const source = nativeSource ? routeSource : undefined;
          const connected = harness && nativeSource ? hasConfiguredConnection(harness, source) : false;
          const retained = harness && nativeSource ? hasConfiguredConnection({...harness, enabled: true, configuredEnabled: true}, source) : false;
          const status = harness ? resolvedWorkflowRowStatus(harness, source, workflowStatus[id]) : workflowStatus[id] ?? "Not connected";
          const continuing = ["Connecting", "Installing", "Uninstalling"].includes(status)
            || Boolean(operationIds[id] || capability?.activeOperationId);
          const installState = harness?.installState ?? capability?.installState;
          const canInstall = installState !== "installed" && capability?.install;
          const options = capability?.connectionOptions;
          const canLogin = capability && installState === "installed" && (options
            ? Boolean(client?.startConnection && options.some(option => option.providerId === "openai" && option.authKind === "subscription" && option.availability === "available"))
            : Boolean(client && capability.loginMethods.length));
          const canKey = capability && installState === "installed" && (options
            ? Boolean(client?.submitConnectionKey && options.some(option => option.providerId === "openai" && option.authKind === "api_key" && option.availability === "available"))
            : Boolean(client?.submitKey && capability.apiKeyProviders.includes("openai")));
          const writable = !forbidden && snapshot.access.mode !== "read_only";
          const action = continuing && writable ? `Review ${name} connection` : connected || retained || (account && canKey) ? `Manage ${name} connection`
            : !writable ? null
            : canInstall ? `Install ${name}` : canLogin || canKey ? `Connect ${name}` : null;
          const usage = source?.fundingKind === "owner_subscription" && source.usage.kind === "subscription_allowance" ? usageLines(source.usage) : null;
          return <article className="matrix-ap-subscription" key={`${kind}:${id}`}>
            <div className="matrix-ap-subscription-head"><strong>{nativeName}{rows.length > 1 ? ` · ${harness?.displayName ?? capability?.displayName}` : ""}</strong>
              <span className="matrix-ap-status-chip" data-state={connected ? "ready" : "attention"}><i aria-hidden="true"/>{continuing ? status === "Not connected" ? "Connecting" : status : connected ? "Connected" : status === "Needs sign-in" ? status : retained ? "Saved connection" : account ? "Saved account" : installState === "missing" ? "Not installed" : "Not connected"}</span>
            </div>
            <p className="matrix-ap-help">Native Codex uses its own account on this computer, independently of Matrix AI. Subscription usage does not use Matrix AI credit.</p>
            {canKey ? <p className="matrix-ap-help">Connect with an OpenAI API key, billed per request by OpenAI. Matrix AI credit is separate.</p> : null}
            {account || source ? <p className="matrix-ap-help">{account?.connectionDetails?.email ?? account?.displayName ?? source?.displayName}</p> : null}
            {connected || retained ? <p className="matrix-ap-help">{source?.fundingKind === "owner_api_key" ? "API key connected · billed by your provider" : usage?.primary ?? "Usage unavailable"}{usage?.secondary ? ` · ${usage.secondary}` : ""}</p> : null}
            {action ? <div className="matrix-ap-workflow-actions matrix-ap-subscription-actions">
              <button type="button" className="matrix-ap-button" disabled={disabled} aria-controls={`matrix-ap-details-${id}`}
                onClick={() => onOpen(id, kind)}>{action}</button>
            </div> : writable ? <p className="matrix-ap-help">{nativeName} connection is unavailable on this computer. Refresh or update this computer to check supported sign-in methods.</p> : null}
          </article>;
        });
      })}
    </div>
    {!forbidden && snapshot.access.mode !== "read_only" ? <button type="button" className="matrix-ap-link-button" disabled={disabled} onClick={onRefresh}>{matrixAnthropicClient ? "Check connections" : "Check subscription connections"}</button> : null}
  </section>;
}
