/** Opt in to additive funding states only in clients with the matching contracts. */
export function canonicalChatProviderCatalogPath(refresh = false, settingsSetup = false): string {
  return `/api/chat-providers?${refresh ? "refresh=true&" : ""}includeConnectionLabels=true&includeConnectionState=true&includeFundingState=true&includeChatFunding=true&includeObservationState=true${settingsSetup ? "&includeSettingsSetupActions=true" : ""}`;
}

/** `harnessDiscovery` probes the computer's CLIs (WS-15): only while All harnesses (93.7) is open (lead #24e). */
export function providerSettingsSnapshotPath(refresh = false, harnessDiscovery = false): string {
  return `/api/ai/provider-settings?includeCapabilities=true&includeFundingState=true&includeChatFunding=true&includeModelCapabilities=true&includeMatrixModelInventory=true&includeAccountDetails=true&includeMatrixAnthropicConnection=true&includeMatrixOpenAiConnection=true&includeClaudeAccountDetails=true&includeUpstreamPreference=true&includeAllowanceWindows=true&includeDailyCreditSpend=true${harnessDiscovery ? "&includeHarnessDiscovery=true&includeHarnessDiscoverySafety=true" : ""}${refresh ? "&refresh=true" : ""}`;
}

export const providerSettingsActionsPath = "/api/ai/provider-settings/actions?includeCapabilities=true&includeFundingState=true&includeChatFunding=true&includeModelCapabilities=true&includeMatrixModelInventory=true&includeMatrixAnthropicConnection=true&includeMatrixOpenAiConnection=true&includeUpstreamPreference=true";

/** Fixed owner-only funding observation; no provider discovery options. */
export const providerSettingsManagedCreditPath = "/api/ai/provider-settings/managed-credit";

/** Older gateways reject unknown query fields on the quiet refresh endpoint. */
export function managedCreditReadPath(includeDailyCreditSpend: boolean): string {
  return includeDailyCreditSpend ? providerSettingsManagedCreditPath + "?includeDailyCreditSpend=true" : providerSettingsManagedCreditPath;
}
