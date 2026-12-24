import { randomUUID } from "../random-uuid.js";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ProviderHarnessInstance,
  ProviderAccessSource,
  ProviderWorkflow,
  ProviderWorkflowConnectionOption,
} from "@matrix-os/contracts";
import { ProviderWorkflowClientError } from "./provider-workflow-client.js";
import { keyFailureMessage } from "./key-format.js";
import { hasConfiguredConnection, hasStaleHermesConnection } from "./harness-connection.js";
import { isHermesTerminalOption, isAntigravityGoogleOption, isCodexExistingAccountOption, isCodexNativeLoginOption, managedConnectionCapability } from "./managed-connection-capability.js";
import { useWorkflowPolling } from "./use-workflow-polling.js";
import { useDialogFocus } from "./use-dialog-focus.js";
import type { ProviderWorkflowClient, ProviderWorkflowUICapability, ProviderWorkflowUIOperation } from "./types.js";

const completionRefreshFailure = "Sign-in completed. Connection status is unavailable. Check again.";
const active = (operation: ProviderWorkflow | null) =>
  operation?.state === "pending" || operation?.state === "running";
/** Ephemeral foreground state is scoped to this exact harness and transport lifetime. */
export type HarnessWorkflowPanelProps = {
  harness: Pick<
    ProviderHarnessInstance,
    "id" | "harness" | "displayName" | "installState" | "authState"
  > & Partial<Pick<ProviderHarnessInstance, "enabled" | "configuredEnabled" | "localObservation" | "selectedAccountId" | "route" | "accessSourceId">>;
  source?: ProviderAccessSource;
  capability: ProviderWorkflowUICapability;
  client: ProviderWorkflowClient;
  disabled: boolean;
  onRefresh: () => void | Promise<void>;
  onRefreshAfterLogin?: (receipt: ProviderWorkflow) => Promise<void>;
  onOpenTerminal: (reference: string) => void;
  onOpenAuthorizationUrl?: (url: string) => void;
  onConnectSaved?: () => Promise<void>;
  connectSavedDisabled?: boolean;
  onDisconnect?: () => Promise<boolean | void>;
  onSetupHarness?: (
    harness: ProviderHarnessInstance["harness"],
  ) => Promise<boolean>;
  onStateChange?: (status: string | null) => void;
  operationId?: string | null;
  onOperationId?: (id: string | null) => void;
  renderConnection?: (changeAccountAction: ReactNode) => ReactNode;
  /** Fresh native identity on a recognized legacy row; does not authorize execution. */
  availableClaudeAccount?: boolean;
  renderAccountActions?: (disabled: boolean) => ReactNode;
  advancedConfiguration?: ReactNode;
  connectRequest?: number;
  /** False where Terminal cannot be shown (Get started): installs say they run in the background. */
  terminalAvailable?: boolean;
};

export function useHarnessWorkflowController({
  harness,
  source,
  capability: advertisedCapability,
  client,
  disabled,
  onRefresh,
  onRefreshAfterLogin,
  onOpenTerminal,
  onOpenAuthorizationUrl,
  onConnectSaved,
  connectSavedDisabled = false,
  onDisconnect,
  onStateChange,
  operationId = null,
  onOperationId,
  renderConnection,
  renderAccountActions,
  advancedConfiguration,
  connectRequest = 0,
  terminalAvailable = true,
}: HarnessWorkflowPanelProps) {
  const managedCapability = managedConnectionCapability(advertisedCapability);
  const capability = harness.harness === "hermes" && !terminalAvailable ? {...managedCapability,
    loginMethods: [], connectionOptions: managedCapability.connectionOptions?.filter(option=>option.method !== "terminal"),
  } : managedCapability;
  const [operation, setCurrentOperation] = useState<ProviderWorkflowUIOperation | null>(null);
  const [existingCodexVerificationFailed, setExistingCodexVerificationFailed] = useState(false);
  const setOperation = (next: ProviderWorkflowUIOperation | null) => {
    setCurrentOperation(next);
    // Capability refresh can keep reporting the same local login after verification fails.
    if (harness.harness === "codex" && next?.kind === "login"
      && (next.state === "failed" || next.state === "expired") && isCodexExistingAccountOption(next.connectionOption)) {
      setExistingCodexVerificationFailed(true);
    }
  };
  const [selectedOption, setSelectedOption] = useState<ProviderWorkflowConnectionOption | null>(null);
  const [method, setMethod] = useState<"key" | "account" | null>(null);
  const [providerId, setProviderId] = useState(
    capability.apiKeyProviders[0] ?? "openai",
  );
  // The provider whose key is being connected names the provider in key failures.
  const keyProviderId = selectedOption?.authKind === "api_key" ? selectedOption.providerId : providerId;
  const keyFailureProvider = keyProviderId === "anthropic" || keyProviderId === "openrouter" ? keyProviderId : "openai";
  const [authorizationCode, setAuthorizationCode] = useState("");
  const [codeSubmitted, setCodeSubmitted] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [pending, setPending] = useState(false);
  const [startingLogin, setStartingLogin] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [terminalReadBlocked, setTerminalReadBlocked] = useState(false);
  const connected = hasConfiguredConnection(harness, source);
  const connectionPresent = connected || hasStaleHermesConnection(harness, source);
  const previousConnection = useRef(connected);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [uninstall, setUninstall] = useState(false);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [seenConnectRequest, setSeenConnectRequest] = useState(connectRequest);
  const connectionPanel = useRef<HTMLElement | null>(null);
  if (seenConnectRequest !== connectRequest) {
    setSeenConnectRequest(connectRequest);
    if (!active(operation) && !pending) setMethod("account");
  }
  useEffect(() => {
    if (connectRequest > 0 && method === "account" && !active(operation) && !pending) {
      connectionPanel.current?.querySelector<HTMLButtonElement>(".matrix-ap-method-card:not(:disabled)")?.focus({ preventScroll: true });
    }
  }, [connectRequest, method, operation, pending]);
  const scope = useRef<AbortController | null>(null);
  const completionRefresh = useRef<object | null>(null);
  const refreshAfterLogin = async (receipt: ProviderWorkflow) => {
    const controller = scope.current;
    if (!controller || controller.signal.aborted || receipt.kind !== "login"
      || receipt.state !== "succeeded" || receipt.harnessInstanceId !== harness.id) return;
    // Poll recovery and a manual status check can complete the same receipt.
    // Only the latest account read may settle foreground feedback.
    const refresh = {};
    completionRefresh.current = refresh;
    const current = () => scope.current === controller && !controller.signal.aborted
      && completionRefresh.current === refresh;
    setReconciling(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: () => void = () => undefined;
    const cancelled = new Promise<void>(resolve => {
      onAbort = resolve;
      controller.signal.addEventListener("abort", onAbort, {once:true});
      if (controller.signal.aborted) resolve();
    });
    try {
      await Promise.race([
        cancelled,
        Promise.resolve(onRefreshAfterLogin ? onRefreshAfterLogin(receipt) : onRefresh()),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("refresh timeout")), 30_000); }),
      ]);
      if (current()) setFailure(value => value === completionRefreshFailure ? null : value);
    } catch (error) {
      if (current()) {
        console.warn("[provider-settings] Connection refresh failed:", error instanceof Error ? error.name : "UnknownError");
        setFailure(completionRefreshFailure);
      }
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", onAbort);
      if (current()) {
        completionRefresh.current = null;
        setReconciling(false);
      }
    }
  };
  const receiptScope = useRef({ client, harnessId: harness.id, accountId: harness.selectedAccountId, sourceId: source?.id });
  const pendingStart = useRef<{
    kind: "login" | "install" | "uninstall";
    method?: "device_code" | "terminal" | "existing_codex" | "browser";
    optionId?: string;
    idempotencyKey: string;
  } | null>(null);
  const dialog = useRef<HTMLElement | null>(null);
  useDialogFocus(dialog, disconnectOpen, () => {
    if (!pending) {
      setDisconnectOpen(false);
      setFailure(null);
    }
  });
  // The committed controls must have their owning scope before interaction;
  // an async capability render can expose them before passive effects run.
  useLayoutEffect(() => {
    const controller = new AbortController();
    scope.current = controller;
    completionRefresh.current = null;
    pendingStart.current = null;
    setSelectedOption(null);
    setApiKey("");
    setAuthorizationCode("");
    setCodeSubmitted(false);
    setMethod(null);
    setOperation(null);
    setExistingCodexVerificationFailed(false);
    setPending(false);
    setStartingLogin(false);
    setReconciling(false);
    setFailure(null);
    setTerminalReadBlocked(false);
    previousConnection.current = connected;
    setDisconnectOpen(false);
    setUninstall(false);
    setCopied(false);
    setProviderId(capability.apiKeyProviders[0] ?? "openai");
    return () => {
      controller.abort();
      scope.current = null;
      onStateChange?.(null);
    };
  }, [client, harness.id, harness.selectedAccountId, source?.id]);
  useEffect(() => {
    const previous = receiptScope.current;
    receiptScope.current = { client, harnessId: harness.id, accountId: harness.selectedAccountId, sourceId: source?.id };
    if (previous.client !== client || previous.harnessId !== harness.id
      || previous.accountId !== harness.selectedAccountId || previous.sourceId !== source?.id) {
      // The parent's remembered receipt belongs to the old account scope.
      // Do not re-read it under the newly selected connection.
      onOperationId?.(null);
      return;
    }
    if (!operationId || operation?.id === operationId) return;
    const controller = new AbortController();
    void client
      .get(operationId, controller.signal)
      .then((value) => {
        if (controller.signal.aborted) return;
        if (value.id !== operationId || value.harnessInstanceId !== harness.id)
          throw new Error("workflow scope mismatch");
        setOperation(value);
        if (value.kind === "login" && active(value)) setMethod("account");
        if (["succeeded", "cancelled"].includes(value.state)) {
          onOperationId?.(null);
          if (value.kind === "login" && value.state === "succeeded") void refreshAfterLogin(value);
          else if (value.kind !== "login") onRefresh();
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          console.warn(
            "[provider-settings] Workflow resume failed:",
            caught instanceof Error ? caught.name : typeof caught,
          );
          setFailure("Connection status is unavailable. Check again.");
        }
      });
    return () => controller.abort();
  }, [operationId, client, harness.id, harness.selectedAccountId, source?.id]);
  useEffect(() => {
    if (operation?.state && !["pending", "running"].includes(operation.state)) {
      setAuthorizationCode("");
      setCodeSubmitted(false);
    }
  }, [operation?.state]);
  const live = (controller: AbortController) =>
    !controller.signal.aborted && scope.current === controller;
  const run = async (action: (signal: AbortSignal) => Promise<void>, context: "start" | "status" | "other" = "other") => {
    const controller = scope.current;
    if (!controller || pending || disabled) return;
    completionRefresh.current = null;
    setReconciling(false);
    setPending(true);
    setFailure(null);
    try {
      await action(controller.signal);
      if (live(controller) && (context === "status" || context === "start")) setTerminalReadBlocked(false);
    } catch (caught) {
      if (live(controller)) {
        if (context === "start" && harness.harness === "codex" && pendingStart.current?.method === "existing_codex") {
          setExistingCodexVerificationFailed(true);
        }
        if (context === "status" && !(caught instanceof ProviderWorkflowClientError && caught.reason === "unavailable")) setTerminalReadBlocked(true);
        console.warn(
          "[provider-settings] Workflow action failed:",
          caught instanceof Error ? caught.name : typeof caught,
        );
        setFailure(
          context === "start" && caught instanceof ProviderWorkflowClientError && caught.reason === "conflict"
            ? "Another connection or agent operation is running. Finish or cancel it, then try again."
            : method === "key"
            ? keyFailureMessage(
                caught instanceof ProviderWorkflowClientError && (caught.reason === "rejected" || caught.reason === "key_workspace_required")
                  ? caught.reason : "unavailable",
                keyFailureProvider,
              )
            : "The connection could not be updated. Try again.",
        );
        if (
          method === "key" &&
          !(
            caught instanceof ProviderWorkflowClientError &&
            (caught.reason === "rejected" || caught.reason === "key_workspace_required")
          )
        )
          onRefresh();
      }
    } finally {
      if (live(controller)) {
        setPending(false);
        setStartingLogin(false);
      }
    }
  };
  const start = (kind: "login" | "install" | "uninstall", terminal = false, option?: ProviderWorkflowConnectionOption) => {
    const startOperation = async (signal: AbortSignal) => {
      const exactOption = option ?? (kind === "login" ? selectedOption ?? operation?.connectionOption ?? undefined : undefined);
      if (kind === "login") {
        // A replacement request may fail before returning a receipt. Keep the
        // old settled ID from putting the chooser back into receipt restoration.
        if (harness.harness === "codex" && isCodexNativeLoginOption(exactOption)
          && operation?.id === operationId && (operation.state === "failed" || operation.state === "expired")) {
          onOperationId?.(null);
        }
        setStartingLogin(true);
        setMethod("account");
        setOperation(null);
        setAuthorizationCode("");
        setCodeSubmitted(false);
        if (harness.harness === "codex" && exactOption) setSelectedOption(exactOption);
      }
      if (kind === "login" && harness.harness !== "claude" && !(harness.harness === "codex" && isCodexNativeLoginOption(exactOption))
        && !(harness.harness === "hermes" && isHermesTerminalOption(exactOption))
        && !(harness.harness === "antigravity" && isAntigravityGoogleOption(exactOption))) throw new Error("connection unavailable");
      if (kind === "login" && capability.connectionOptions && (!exactOption || !client.startConnection
        || !capability.connectionOptions.some(item => item.id === exactOption.id && item.availability === "available" && item.authKind === "subscription")))
        throw new Error("connection unavailable");
      const loginMethod = exactOption?.method ?? (
        kind === "login"
          ? terminal ? "terminal" : capability.loginMethods.includes("browser")
            ? "browser"
            : capability.loginMethods.includes("existing_codex")
            ? "existing_codex"
            : capability.loginMethods.includes("device_code")
            ? "device_code"
            : "terminal"
          : undefined);
      if (
        !pendingStart.current ||
        pendingStart.current.kind !== kind ||
        pendingStart.current.method !== loginMethod || pendingStart.current.optionId !== exactOption?.id
      ) {
        pendingStart.current = {
          kind,
          ...(loginMethod ? { method: loginMethod } : {}),
          ...(exactOption ? {optionId: exactOption.id} : {}),
          idempotencyKey: randomUUID(),
        };
      }
      const result = exactOption ? await client.startConnection!({harnessInstanceId: harness.id,
        optionId: exactOption.id, idempotencyKey: pendingStart.current.idempotencyKey}, signal)
        : await client.start({harnessInstanceId: harness.id, kind, method: loginMethod,
          idempotencyKey: pendingStart.current.idempotencyKey}, signal);
      if (kind === "login" && harness.harness === "codex" && !isCodexNativeLoginOption(result.connectionOption)) throw new Error("workflow scope mismatch");
      if (kind === "login" && harness.harness === "hermes" && (!isHermesTerminalOption(result.connectionOption) || result.connectionOption?.providerId !== exactOption?.providerId)) throw new Error("workflow scope mismatch");
      if (kind === "login" && harness.harness === "antigravity" && !isAntigravityGoogleOption(result.connectionOption)) throw new Error("workflow scope mismatch");
      if (exactOption && result.connectionOption?.id !== exactOption.id) throw new Error("workflow scope mismatch");
      if (result.harnessInstanceId !== harness.id || result.kind !== kind)
        throw new Error("workflow scope mismatch");
      if (!signal.aborted) {
        pendingStart.current = null;
        setOperation(result);
        onOperationId?.(result.id);
        if (kind === "login") setMethod(result.state === "succeeded" ? null : "account");
        if (result.state === "succeeded") {
          onOperationId?.(null);
          if (kind === "login") void refreshAfterLogin(result);
          else onRefresh();
        }
        if (
          result.terminalSessionId &&
          (kind !== "login" || (loginMethod === "terminal" && harness.harness !== "codex"))
        )
          onOpenTerminal(result.terminalSessionId);
      }
    };
    // react-doctor-disable-next-line react-doctor/no-impure-state-updater -- run is the abortable async workflow above, not a React state setter; this callback executes once per explicit event.
    return run(startOperation, "start");
  };
  useEffect(() => {
    // A failed receipt or completion refresh can outlive native sign-in. Only
    // reconcile a newly confirmed connection; replacement errors on an
    // already connected account and unrelated action errors remain visible.
    if (pending || active(operation)) return;
    if (connected && !previousConnection.current) setExistingCodexVerificationFailed(false);
    if (connected && !previousConnection.current && operation?.kind === "login"
      && (operation.state === "failed" || operation.state === "expired"
        || (operation.state === "succeeded" && failure === completionRefreshFailure))) {
      setOperation(null);
      setFailure(null);
      setMethod(null);
      onOperationId?.(null);
    }
    previousConnection.current = connected;
  }, [connected, pending, operation, failure, onOperationId]);
  useEffect(() => {
    onStateChange?.(
      disconnectOpen ? null : pending || reconciling || active(operation)
        ? operation?.kind === "install"
          ? "Installing"
          : operation?.kind === "uninstall"
            ? "Uninstalling"
            : "Connecting"
        : failure ||
            operation?.state === "failed" ||
            operation?.state === "expired"
          ? "Couldn't connect"
          : null,
    );
  }, [pending, reconciling, operation, failure, disconnectOpen]);
  const { stop: stopPolling, restart: restartPolling } = useWorkflowPolling({ operation, client, harnessId: harness.id,
    onFailure: retryable => {
      setFailure("Connection status is unavailable. Check again.");
      if (!retryable) setTerminalReadBlocked(true);
    },
    onUpdate: next => {
      setTerminalReadBlocked(false);
      setOperation(next);
      setFailure(null);
      setNow(Date.now());
      if (next.state === "succeeded") {
        onOperationId?.(null);
        setMethod(null);
        setApiKey("");
        if (next.kind === "login") void refreshAfterLogin(next);
        else onRefresh();
      }
    },
  });
  useEffect(() => {
    if (!active(operation)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [operation?.id, operation?.state]);
  const failed =
    operation?.state === "failed" || operation?.state === "expired";
  const seconds = operation
    ? Math.max(0, Math.ceil((Date.parse(operation.expiresAt) - now) / 1000))
    : 0;
  const canContinueInTerminal = active(operation) && seconds > 0 && !terminalReadBlocked;
  const connecting = active(operation);
  const reuseCodex = capability.loginMethods.includes("existing_codex");
  const browserLogin = harness.harness === "claude" && (operation?.connectionOption ? operation.connectionOption.method === "browser" : capability.loginMethods.includes("browser")) && !!client.submitCode;
  const inlineLogin = capability.loginMethods.includes("device_code") || reuseCodex || browserLogin;
  const hasSubscription =
    harness.harness === "codex" || harness.harness === "claude";
  const subscriptionProvider = operation?.connectionOption?.providerId ?? selectedOption?.providerId;
  const subscriptionName = subscriptionProvider ? {openai: "ChatGPT", anthropic: "Claude", openrouter: "OpenRouter", google: "Google"}[subscriptionProvider] :
    harness.harness === "codex"
      ? "ChatGPT"
      : harness.harness === "claude"
        ? "Claude"
        : harness.displayName;
  const back = () => {
    completionRefresh.current = null;
    setReconciling(false);
    pendingStart.current = null;
    onOperationId?.(null);
    setMethod(null);
    setSelectedOption(null);
    setApiKey("");
    setAuthorizationCode("");
    setCodeSubmitted(false);
    setFailure(null);
    setOperation(null);
  };

  return { canContinueInTerminal, selectedOption, setSelectedOption, harness, source, capability, client, disabled, onRefresh, onOpenTerminal, onOpenAuthorizationUrl, onConnectSaved, connectSavedDisabled, onDisconnect, onStateChange, operationId, onOperationId, renderConnection, renderAccountActions, advancedConfiguration, connectRequest, operation, setOperation, method, setMethod, providerId, setProviderId, authorizationCode, setAuthorizationCode, codeSubmitted, setCodeSubmitted, apiKey, setApiKey, pending, startingLogin, reconciling, refreshAfterLogin, failure, setFailure, connected, connectionPresent, disconnectOpen, setDisconnectOpen, uninstall, setUninstall, copied, setCopied, connectionPanel, pendingStart, dialog, run, start, stopPolling, restartPolling, failed, seconds, connecting, reuseCodex, existingCodexVerificationFailed, browserLogin, inlineLogin, hasSubscription, subscriptionName, back };
}
export type HarnessWorkflowController = ReturnType<typeof useHarnessWorkflowController>;
