import type { CanonicalProviderDriverKind, ProviderSettingsSnapshot } from "@matrix-os/contracts";
import type { PoolAccountKind, PoolHarness } from "@matrix-os/contracts/ai-accounts";
import { MANAGED_PI_INSTANCE_ID } from "../bots/route-resolver.js";
import type { HarnessSettingsSnapshotReader } from "./provider-catalog.js";

/**
 * Which owner account a Chat run is actually billed to (5.5 mid-task switch, ENG-771).
 *
 * The account is proven from the saved harness route, never from a label, a model
 * name or the pool's own expectation: the one enabled harness must route through a
 * provider-account access source whose account is the harness's selected account.
 * Matrix-funded routes prove the pool's Matrix AI credit member. Everything else
 * (native harness profiles, kernel, Hermes, OpenClaw, Matrix bot instances, the
 * Matrix-held Anthropic/OpenAI/ChatGPT plan routes) is unverified and proves nothing.
 */
export const MATRIX_CREDIT_ACCOUNT_REF = "matrix-ai-credit";

const DRIVER_HARNESS: Partial<Record<CanonicalProviderDriverKind, PoolHarness>> = {
  claude_code: "claude", codex: "codex", opencode: "opencode", pi: "pi", matrix_pi: "pi",
};

/** The account-pool harness a Chat driver runs as; null for drivers outside the pool. */
export function poolHarnessForDriver(driverKind: string): PoolHarness | null {
  return DRIVER_HARNESS[driverKind as CanonicalProviderDriverKind] ?? null;
}

export function driversForPoolHarness(harness: PoolHarness): CanonicalProviderDriverKind[] {
  return (Object.entries(DRIVER_HARNESS) as Array<[CanonicalProviderDriverKind, PoolHarness]>)
    .filter(([, value]) => value === harness).map(([driver]) => driver);
}

/** Settings harness kinds whose saved route chooses the account of the `<driver>_default` Chat instance. */
const SETTINGS_HARNESS: Partial<Record<CanonicalProviderDriverKind, ProviderSettingsSnapshot["harnesses"][number]["harness"]>> = {
  claude_code: "claude", codex: "codex", opencode: "opencode", pi: "pi",
};
const MATRIX_FUNDED = new Set(["matrix_included", "matrix_addon"]);

export interface RunAccountView {
  /** The exact account the instance's current route proves, or null when nothing is proven. */
  accountFor(instance: { driverKind: string; id: string }): string | null;
  /** The actual kind of a proven account. A team seat is never provable from Settings. */
  kindOf(accountRef: string): Exclude<PoolAccountKind, "team_seat"> | null;
}

export interface RunAccountSnapshot {
  accountRef: string | null;
  claudeProfileGeneration: number | null;
}

export interface ChatRunAccountProof {
  read(): Promise<RunAccountView>;
  /** Admission proof for one instance, for a source that proves accounts per instance (per-account Claude profiles). */
  proveInstance?(instance: { driverKind: string; id: string }): Promise<RunAccountSnapshot>;
}

/** Pure projection of one Settings snapshot (a V3 projection: its account ids are V3 account ids). */
export function runAccountView(snapshot: ProviderSettingsSnapshot | null): RunAccountView {
  return {
    accountFor(instance) {
      if (instance.driverKind === "matrix_pi") {
        return instance.id === MANAGED_PI_INSTANCE_ID ? MATRIX_CREDIT_ACCOUNT_REF : null;
      }
      const kind = SETTINGS_HARNESS[instance.driverKind as CanonicalProviderDriverKind];
      if (!kind || !snapshot || instance.id !== `${instance.driverKind}_default`) return null;
      const enabled = snapshot.harnesses.filter((harness) => harness.harness === kind
        && !(kind === "claude" && harness.id === "harness_kernel") && (harness.configuredEnabled ?? harness.enabled));
      const harness = enabled.length === 1 && enabled[0]!.enabled ? enabled[0]! : undefined;
      const source = harness && snapshot.accessSources.find((candidate) => candidate.id === harness.accessSourceId);
      if (!harness || !source) return null;
      if (source.kind === "matrix_gateway") {
        return (kind === "pi" || kind === "opencode") && MATRIX_FUNDED.has(source.fundingKind) ? MATRIX_CREDIT_ACCOUNT_REF : null;
      }
      if (source.kind !== "provider_account" || source.accountId === null || harness.selectedAccountId !== source.accountId) return null;
      return snapshot.accounts.some((account) => account.id === source.accountId) ? source.accountId : null;
    },
    kindOf(accountRef) {
      if (accountRef === MATRIX_CREDIT_ACCOUNT_REF) return "matrix_credit";
      const account = snapshot?.accounts.find((candidate) => candidate.id === accountRef);
      if (!account) return null;
      // Same classification as the pool's candidate list: OAuth and terminal logins are personal subscriptions.
      return account.authMethod === "api_key" ? "api_key" : "personal_subscription";
    },
  };
}

export function createChatRunAccountProof(settings: HarnessSettingsSnapshotReader): ChatRunAccountProof {
  return {
    async read() {
      // Funded probes add nothing here: the proof reads saved routes and account identities only.
      return runAccountView(await settings.getSnapshot({ suppressFundedProbes: true }));
    },
  };
}

/** Admission-time proof. A failed read leaves the run unverified (no automatic switch), never blocks the turn. */
export async function proveRunAccount(proof: ChatRunAccountProof | undefined,
  instance: { driverKind: string; id: string }): Promise<RunAccountSnapshot> {
  const unverified = { accountRef: null, claudeProfileGeneration: null };
  if (!proof || !poolHarnessForDriver(instance.driverKind)) return unverified;
  if (instance.driverKind === "matrix_pi") {
    return { accountRef: runAccountView(null).accountFor(instance), claudeProfileGeneration: null };
  }
  try {
    return proof.proveInstance ? await proof.proveInstance(instance)
      : { accountRef: (await proof.read()).accountFor(instance), claudeProfileGeneration: null };
  } catch (error: unknown) {
    console.warn("[chat/run-account] Account proof unavailable; recording the run as unverified:",
      error instanceof Error ? error.name : "UnknownError");
    return unverified;
  }
}
