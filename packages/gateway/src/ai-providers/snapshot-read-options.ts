/** Persisted Chat authority, read by the server rather than supplied by a peer. */
export interface CollaborationChatProviderRoute {
  driverKind: "claude_code" | "codex";
  modelId: string;
}

/** Trusted server read options, never persisted or accepted from renderer inputs. */
export interface ProviderSnapshotReadOptions {
  collaborationChatRoute?: CollaborationChatProviderRoute;
  refresh?: boolean;
  /** Explicit owner discovery or setup for OpenCode. Passive Settings reads omit this. */
  includeDisabledOpenCodeDiscovery?: boolean;
  /** Exact managed Matrix admission skips unrelated native inventory; never cache its authority. */
  admissionScope?: "managed_matrix" | "canonical_matrix";
  /** Trusted runtime-owner-only identity/allowance enrichment; never renderer input. */
  includeNativeAccountMetadata?: boolean;
  /**
   * Admission for one selected harness: observe only these native identities.
   * Omitted means every installed native harness. Never renderer input.
   */
  nativeAccountHarnesses?: readonly ("codex" | "hermes" | "claude_code")[];
  /** Server-verified runtime owner only: repair an existing saved native selection. */
  recoverNativeConnection?: boolean;
  /** Foreground login completion verifies identity independently of quota. */
  includeNativeAccountUsage?: boolean;
  /** Owner Settings may use an available observation while a slow quota probe continues. */
  backgroundNativeAccountUsage?: boolean;
  includeDailyCreditSpend?: boolean;
  signal?: AbortSignal;
  /** Original server request deadline (epoch ms), including Settings queue time; cannot extend renewal budgets. */
  nativeObservationDeadline?: number;
  /** Recipe-only exact selected key/model; never accepted from renderer input. */
  ownerKeyPreflight?: { modelId: string; credentialFingerprint: string };
  /** Recipe preflight must not pay generic funded probes before identity/catalog gates. */
  suppressFundedProbes?: boolean;
  /** Identity-only onboarding reads skip remote verification of unrelated owner routes. */
  suppressOwnerProbes?: boolean;
}
