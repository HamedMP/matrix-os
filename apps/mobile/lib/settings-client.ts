// The Settings part of the mobile client (spec 2794 D3): computers, billing,
// account export and deletion, appearance, and the Provider V3 snapshot.
// Screens reach it through `useMobileClient()`; request helpers stay in lib/requests.
import { AccessibilityInfo } from "react-native";
import { ProviderSettingsSnapshotSchema, type ProviderSettingsSnapshot } from "@matrix-os/contracts";

import { billingPlanName } from "@/lib/billing-plan";
import { FeatureUnsupportedError, type MobileClientDeps } from "@/lib/client";
import {
  AccountDeletionRequestError,
  cancelAccountDeletion,
  fetchAccountDeletionStatus,
  fetchAccountExportFiles,
  fetchAccountRecords,
  fetchActiveComputer,
  fetchMobileBillingStatus,
  scheduleAccountDeletion,
  type AccountDeletionStatus,
  type AccountExportPage,
} from "@/lib/requests";
import { buildGatewayRequestUrl, fetchAuthenticatedJson, type RequestToken } from "@/lib/requests/http";
import { getSelectedGatewayConnection, getSettings, saveSettings, type AppSettings } from "@/lib/storage";
import type { StudioComputer } from "@/lib/studio/model";
import { applyMobileThemePreference } from "@/lib/theme-preference";

export type { AccountDeletionStatus, AccountExportPage } from "@/lib/requests";

export type SettingsComputerState = "online" | "starting" | "asleep" | "retrying" | "offline";

export interface SettingsComputer {
  id: string;
  label: string;
  kind: StudioComputer["kind"];
  state: SettingsComputerState;
  /** "free" for a free cloud computer; absent when the inventory does not say. */
  plan?: "free";
  /** The reconnect attempt the computer reports while retrying. */
  retryCount?: number;
  /** Epoch ms of the last contact, for an offline computer. */
  lastSeenAt?: number | null;
}

export type ThemeChoice = AppSettings["theme"];

export interface ProviderHarnessRow {
  /** Harness instance id. */
  id: string;
  /** Harness kind (codex, pi, …), for the logo. */
  kind?: string;
  name: string;
  account: string | null;
  status: string;
  /** The access source that pays for a run, by its display name. */
  paidThrough: string | null;
  canSignIn: boolean;
}

export interface SettingsClientMembers {
  settings: {
    computers: {
      list(): Promise<{ computers: SettingsComputer[]; selectedId: string | null }>;
      wake(id: string): Promise<void>;
    };
    appearance: {
      get(): Promise<{ theme: ThemeChoice; reduceMotion: boolean }>;
      set(theme: ThemeChoice): Promise<void>;
    };
  };
  billing: { status(): Promise<{ plan: string } | null> };
  account: {
    deletion: {
      status(): Promise<AccountDeletionStatus>;
      request(): Promise<AccountDeletionStatus>;
      cancel(): Promise<AccountDeletionStatus>;
    };
    export: {
      files(cursor?: string): Promise<AccountExportPage>;
      records(): Promise<string>;
    };
  };
  providers: { snapshot(): Promise<{ harnesses: ProviderHarnessRow[] }> };
}

const PROVIDERS_UNAVAILABLE = "Agents and providers unavailable. Try again.";
const BILLING_UNAVAILABLE = "Billing information unavailable.";
const PROVIDER_TIMEOUT_MS = 10_000;
// The server lists several storage locations in turn, so a page can be empty
// while a later one holds backups. One request follows the cursor past empty
// pages, up to this many reads; beyond that the screen offers "Load more".
const MAX_EXPORT_PAGE_REQUESTS = 5;

const STATE_OF: Record<StudioComputer["availability"], SettingsComputerState> = {
  available: "online",
  starting: "starting",
  unavailable: "offline",
};

const AUTH_STATUS: Record<ProviderSettingsSnapshot["harnesses"][number]["authState"], string> = {
  authenticated: "Ready",
  authenticating: "Signing in",
  unauthenticated: "Not signed in",
  expired: "Sign-in expired",
  failed: "Sign-in failed",
  unknown: "Status unknown",
};

/** One row per harness, read only from the snapshot: no auth is inferred here. */
export function harnessRowsFromSnapshot(snapshot: ProviderSettingsSnapshot): ProviderHarnessRow[] {
  const accounts = new Map(snapshot.accounts.map((account) => [account.id, account]));
  const sources = new Map(snapshot.accessSources.map((source) => [source.id, source]));
  const canStartLogin = snapshot.access.mode === "writable" && snapshot.supportedActions.includes("start_login");
  return snapshot.harnesses.map((harness) => {
    const installed = harness.installState === "installed";
    const ready = harness.authState === "authenticated";
    const status = !installed ? "Not installed" : ready && !harness.enabled ? "Off" : AUTH_STATUS[harness.authState];
    const source = harness.accessSourceId ? sources.get(harness.accessSourceId) : undefined;
    const signedOut = ["unauthenticated", "expired", "failed"].includes(harness.authState);
    return {
      id: harness.id,
      kind: harness.harness,
      name: harness.displayName,
      account: harness.selectedAccountId ? accounts.get(harness.selectedAccountId)?.displayName ?? null : null,
      status,
      paidThrough: ready && source ? source.displayName : null,
      canSignIn: installed && signedOut && canStartLogin && harness.loginMethods.length > 0,
    };
  });
}

/** Wires the Settings members onto the client; `listComputers` is the client's own inventory read. */
export function createSettingsClient(deps: MobileClientDeps, listComputers: () => Promise<StudioComputer[]>): SettingsClientMembers {
  async function clerkToken(): Promise<string> {
    const token = await deps.getToken();
    if (!token) throw new AccountDeletionRequestError("unavailable");
    return token;
  }

  /** The selected computer's gateway and credential: a self-hosted login, or the account's active hosted computer. */
  async function selectedGateway(): Promise<{ baseUrl: string; token: RequestToken }> {
    const connection = await deps.getConnection();
    if (!deps.isHosted(connection.url)) {
      return { baseUrl: connection.url, token: async () => connection.token ?? null };
    }
    const token = await deps.getToken();
    if (!token) throw new Error(PROVIDERS_UNAVAILABLE);
    const computer = await fetchActiveComputer(token);
    if (!computer) throw new Error(PROVIDERS_UNAVAILABLE);
    return { baseUrl: `${deps.hostedUrl}${computer.gatewayPath}`, token: deps.getToken };
  }

  return {
    settings: {
      computers: {
        list: async () => {
          const [computers, connection] = await Promise.all([listComputers(), getSelectedGatewayConnection()]);
          // swarm-stub: WS-15 asleep state + wake. The inventory has no asleep, retry or plan fields yet,
          // so every computer maps from its availability alone until WS-15 reports them.
          const rows = computers.map((computer): SettingsComputer => ({
            id: computer.id,
            label: computer.label,
            kind: computer.kind,
            state: STATE_OF[computer.availability],
          }));
          const selected = computers.find((computer) => computer.kind === "self_hosted" || computer.slot === connection.runtimeSlot);
          return { computers: rows, selectedId: selected?.id ?? null };
        },
        // swarm-stub: WS-15 asleep state + wake. No wake endpoint exists yet (the platform wakes a
        // sleeping computer only when a request reaches it), so this refuses instead of pretending.
        wake: async () => {
          throw new FeatureUnsupportedError();
        },
      },
      appearance: {
        get: async () => {
          const [settings, reduceMotion] = await Promise.all([getSettings(), AccessibilityInfo.isReduceMotionEnabled()]);
          return { theme: settings.theme, reduceMotion };
        },
        set: async (theme) => {
          await saveSettings({ theme });
          applyMobileThemePreference(theme);
        },
      },
    },
    billing: {
      status: async () => {
        const token = await deps.getToken();
        if (!token) throw new Error(BILLING_UNAVAILABLE);
        const computer = await fetchActiveComputer(token);
        if (!computer) return null;
        const billing = await fetchMobileBillingStatus(token, computer.runtimeSlot);
        return billing.entitlement ? { plan: billingPlanName(billing.entitlement.planSlug) } : null;
      },
    },
    account: {
      deletion: {
        status: async () => fetchAccountDeletionStatus(await clerkToken()),
        request: async () => scheduleAccountDeletion(await clerkToken()),
        cancel: async () => cancelAccountDeletion(await clerkToken()),
      },
      export: {
        files: async (cursor) => {
          let next = await fetchAccountExportFiles(await clerkToken(), cursor);
          for (let reads = 1; next.files.length === 0 && next.nextCursor && reads < MAX_EXPORT_PAGE_REQUESTS; reads += 1) {
            next = await fetchAccountExportFiles(await clerkToken(), next.nextCursor);
          }
          return next;
        },
        records: async () => fetchAccountRecords(await clerkToken()),
      },
    },
    providers: {
      snapshot: async () => {
        const gateway = await selectedGateway();
        const snapshot = await fetchAuthenticatedJson({
          url: buildGatewayRequestUrl(gateway.baseUrl, "/api/ai/provider-settings"),
          token: gateway.token,
          schema: ProviderSettingsSnapshotSchema,
          errorMessage: PROVIDERS_UNAVAILABLE,
          timeoutMs: PROVIDER_TIMEOUT_MS,
        });
        return { harnesses: harnessRowsFromSnapshot(snapshot) };
      },
    },
  };
}
