import {
  MESSAGING_BRIDGE_NETWORKS,
  MESSAGING_BRIDGE_NETWORK_LABELS,
  type MessagingBridgeLoginStep,
  type MessagingBridgeNetwork,
  type MessagingBridgeStatus,
} from "@matrix-os/contracts/messaging-bridge";

export type ChatAccount = MessagingBridgeStatus["networks"][number]["accounts"][number];
export type ChatAccountState = ChatAccount["state"];
export type ChatAppTone = "default" | "success" | "warning" | "error";

export interface ChatAppAccountRow {
  accountId: string;
  label: string;
  state: ChatAccountState;
  stateLabel: string;
  tone: ChatAppTone;
}

export interface ChatAppNetworkRow {
  network: MessagingBridgeNetwork;
  label: string;
  accounts: ChatAppAccountRow[];
  /** This provider's bridge is down while others work; linking waits until it is back. */
  unavailable: boolean;
  /** `null` when every account on this network is healthy or still connecting, or the provider is down. */
  action: "connect" | "reconnect" | null;
}

export type ChatAppsSectionState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "not_enabled" }
  | { kind: "unavailable" }
  | { kind: "ready"; rows: ChatAppNetworkRow[]; hasAccounts: boolean };

const STATE_COPY: Record<ChatAccountState, { label: string; tone: ChatAppTone }> = {
  connected: { label: "Connected", tone: "success" },
  connecting: { label: "Connecting…", tone: "default" },
  needs_relink: { label: "Needs reconnecting", tone: "warning" },
  unknown: { label: "Status unknown", tone: "default" },
};

export function networkLabel(network: MessagingBridgeNetwork): string {
  return MESSAGING_BRIDGE_NETWORK_LABELS[network];
}

export function chatAccountLabel(network: MessagingBridgeNetwork, account: ChatAccount): string {
  const name = account.displayName?.trim();
  return name ? name : `${networkLabel(network)} account`;
}

export function deriveChatAppsSection(input: {
  status: MessagingBridgeStatus | null;
  loading: boolean;
  error: string | null;
}): ChatAppsSectionState {
  if (input.loading && !input.status) return { kind: "loading" };
  if (input.error) return { kind: "error", message: input.error };
  if (!input.status) return { kind: "loading" };
  if (input.status.availability === "not_enabled") return { kind: "not_enabled" };
  if (input.status.availability === "unavailable") return { kind: "unavailable" };
  const offered = new Map(input.status.networks.map((entry) => [entry.network, entry]));
  const rows = MESSAGING_BRIDGE_NETWORKS.filter((network) => offered.has(network)).map((network): ChatAppNetworkRow => {
    const unavailable = offered.get(network)?.availability === "unavailable";
    const accounts = (offered.get(network)?.accounts ?? []).map((account) => ({
      accountId: account.accountId,
      label: chatAccountLabel(network, account),
      state: account.state,
      stateLabel: STATE_COPY[account.state].label,
      tone: STATE_COPY[account.state].tone,
    }));
    const action = unavailable ? null : accounts.length === 0 ? "connect" : accounts.some((a) => a.state === "needs_relink") ? "reconnect" : null;
    return { network, label: networkLabel(network), accounts, unavailable, action };
  });
  return { kind: "ready", rows, hasAccounts: rows.some((row) => row.accounts.length > 0) };
}

/** WhatsApp and LinkedIn bridges are unofficial clients; the owner is told before linking. */
export function needsUnofficialWarning(network: MessagingBridgeNetwork): boolean {
  return network === "whatsapp" || network === "linkedin";
}

type FailureReason = Extract<MessagingBridgeLoginStep, { type: "failed" }>["reason"];

const FAILURE_COPY: Record<FailureReason, string> = {
  expired: "The link request expired. Try again.",
  rejected: "The app did not accept this link request. Check the details and try again.",
  bridge_unavailable: "Linking is unavailable right now. Try again in a few minutes.",
  unknown: "Linking did not finish. Try again.",
};

export function linkFailureMessage(reason: FailureReason): string {
  return FAILURE_COPY[reason];
}
