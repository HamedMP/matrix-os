import type {
  ProviderAccessSource,
  ProviderAccount,
  ProviderHarnessInstance,
  ProviderSettingsSnapshot,
} from "@matrix-os/contracts";
import type { AccountPool } from "@matrix-os/contracts/ai-accounts";
import type { MutationInput } from "./api";
import type { PillTone, QuotaTone } from "@matrix-os/studio-ui";
import { quotaTone } from "@matrix-os/studio-ui";
import { noSignInSources } from "./no-sign-in";

/**
 * Pure projections of the provider-settings V3 snapshot (`GET /api/ai/provider-settings`) into the
 * rows Figma draws: 3g.1 harness table, 5.5 accounts with usage windows, 34.11 account pool.
 */

export interface Status { label: string; tone: PillTone }

export interface RouteRow {
  /** Harness kind ("claude", "codex", ...); also the AgentMark id. */
  harness: string;
  instanceId: string | null;
  name: string;
  paidThrough: string;
  model: string;
  status: Status;
  /** "Turn on" (3g.1): the one mutation that makes this harness runnable without a key, when there is one. */
  turnOn?: MutationInput;
}

export interface UsageWindowView { id: string; label: string; percent: number; caption: string; tone: QuotaTone }

export interface AccountRowView {
  id: string;
  name: string;
  /** AgentMark id for the row tile. */
  mark: string;
  /** "Claude Code · subscription", "Any harness · managed". */
  source: string;
  windows: UsageWindowView[];
  /** Dollar windows (credit, API keys): one bar with a money caption. */
  signedIn: boolean;
  /** Harness kinds that can use this account. */
  harnesses: string[];
  status: Status;
  /** True for Matrix AI credit (no menu actions for sign-out). */
  managed: boolean;
}

const HARNESS_PRODUCT: Record<string, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode", pi: "Pi", hermes: "Hermes", openclaw: "OpenClaw", antigravity: "Antigravity" };

/** "resets in 1h 12m" for a reset time; null when unknown or passed. */
export function resetsIn(resetsAt: string | null | undefined, now: number): string | null {
  if (!resetsAt) return null;
  const minutes = Math.ceil((Date.parse(resetsAt) - now) / 60_000);
  if (!(minutes > 0)) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `resets in ${days}d ${hours}h`;
  return hours > 0 ? `resets in ${hours}h ${rest}m` : `resets in ${rest}m`;
}

export const usd = (micro: number) => {
  const dollars = micro / 1_000_000;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
};

function modelName(snapshot: ProviderSettingsSnapshot, providerId: string, modelId: string): string {
  const provider = snapshot.modelProviders.find((candidate) => candidate.id === providerId);
  const model = provider?.models.find((candidate) => candidate.id === modelId)
    ?? snapshot.modelProviders.flatMap((candidate) => candidate.models).find((candidate) => candidate.id === modelId);
  if (model) return model.displayName;
  if (modelId === "provider-default") return "Default";
  return humanModel(modelId);
}

/** A readable name for a model id the catalog doesn't know yet: "claude-fable-5" -> "Fable 5". */
export function humanModel(modelId: string): string {
  const bare = modelId.replace(/^@cf\/[^/]+\//, "").replace(/^[a-z]+:/, "").replace(/^claude-/, "").replace(/-\d{4,}$/, "");
  return bare.split(/[-_]/).filter(Boolean).map((part) => (/^gpt$/i.test(part) ? "GPT" : part.charAt(0).toUpperCase() + part.slice(1))).join(" ")
    .replace(/^GPT (\d)/, "GPT-$1");
}

function sourceOf(snapshot: ProviderSettingsSnapshot, id: string | null | undefined): ProviderAccessSource | undefined {
  return id ? snapshot.accessSources.find((source) => source.id === id) : undefined;
}

function planSuffix(account: ProviderAccount | undefined): string {
  const plan = account?.connectionDetails?.planName;
  if (!plan) return "";
  return ` · ${plan.replace(/^(Claude|ChatGPT) /, "")}`;
}

/** Ready / Sign in / Disabled ... for one harness, from install, enablement, auth and source readiness. */
export function harnessStatus(harness: ProviderHarnessInstance, source: ProviderAccessSource | undefined, readOnly: boolean): Status {
  if (harness.configuredEnabled === false && !harness.enabled) return { label: "Disabled", tone: "neutral" };
  if (harness.installState === "missing" || harness.installState === "failed") return { label: "Install", tone: "needs-you" };
  if (harness.installState === "installing") return { label: "Installing", tone: "working" };
  if (harness.authState === "unauthenticated" || harness.authState === "expired") {
    return { label: (harness.harness as string) === "antigravity" ? "Sign in with Google" : "Sign in", tone: "needs-you" };
  }
  if (source?.readiness.state === "ready" && harness.enabled) return { label: "Ready", tone: "done" };
  if (source?.readiness.state === "auth_required" || source?.readiness.state === "expired") return { label: "Sign in", tone: "needs-you" };
  if (source?.readiness.safeReason === "credit_required") return { label: "Add credit", tone: "needs-you" };
  if (readOnly || harness.connectivity === "offline" || harness.installState === "unknown") return { label: "Offline", tone: "neutral" };
  return { label: "Set up", tone: "needs-you" };
}

/**
 * A harness that is installed and signed-in-free but switched off, or that has a keyless (Matrix AI)
 * route ready while it isn't enabled, turns on in one click instead of reading "Disabled"/"Set up".
 */
export function turnOnFor(snapshot: ProviderSettingsSnapshot, harness: ProviderHarnessInstance, source: ProviderAccessSource | undefined): { turnOn: MutationInput } | Record<string, never> {
  if (harness.enabled || harness.installState === "missing" || harness.installState === "failed" || harness.installState === "installing") return {};
  if (source?.readiness.state === "ready") return { turnOn: { type: "set_harness_enabled", harnessInstanceId: harness.id, enabled: true } };
  // Matrix AI's managed route serves the generic harnesses (Pi, OpenCode); Claude and Codex need their own sign-in.
  const keyless = (harness.harness as string) === "pi" || (harness.harness as string) === "opencode"
    ? snapshot.accessSources.find((candidate) => candidate.kind === "matrix_gateway" && candidate.readiness.state === "ready")
    : undefined;
  if (keyless) return { turnOn: { type: "select_access_source", harnessInstanceId: harness.id, accessSourceId: keyless.id, enableHarness: true } };
  if (harness.configuredEnabled === false) return { turnOn: { type: "set_harness_enabled", harnessInstanceId: harness.id, enabled: true } };
  return {};
}

/** 3g.1 table: one row per harness on this computer (catalog harnesses not added yet read "Not set up"). */
export function routeRows(snapshot: ProviderSettingsSnapshot, noSignIn: ReadonlySet<string> = noSignInSources()): RouteRow[] {
  const readOnly = snapshot.access.mode === "read_only";
  const rows: RouteRow[] = snapshot.harnesses.map((harness) => {
    const source = sourceOf(snapshot, harness.accessSourceId ?? harness.configuredAccessSourceId);
    const account = snapshot.accounts.find((candidate) => candidate.id === (harness.selectedAccountId ?? source?.accountId));
    // A harness whose own route needs no sign-in (OpenCode's free models) is ready once it's on.
    const free = Boolean(source && noSignIn.has(source.id) && !source.accountId);
    let paidThrough = source?.displayName ?? account?.displayName ?? "Not connected";
    if (source?.kind === "matrix_gateway") paidThrough = "Matrix AI";
    else if (free) paidThrough = "Free · no sign-in needed";
    paidThrough += planSuffix(account);
    const status = free && harness.enabled && harness.installState !== "missing" && harness.installState !== "failed" && !readOnly
      ? { label: "Ready", tone: "done" as const }
      : harnessStatus(harness, source, readOnly);
    return {
      harness: harness.harness,
      instanceId: harness.id,
      name: harness.displayName,
      paidThrough,
      model: modelName(snapshot, harness.route.providerId, harness.route.modelId),
      status,
      ...(readOnly ? {} : free && !harness.enabled && harness.installState !== "missing" && harness.installState !== "failed"
        ? { turnOn: { type: "set_harness_enabled", harnessInstanceId: harness.id, enabled: true } satisfies MutationInput }
        : turnOnFor(snapshot, harness, source)),
    };
  });
  for (const entry of snapshot.harnessCatalog) {
    if (rows.some((row) => row.harness === entry.harness)) continue;
    rows.push({ harness: entry.harness, instanceId: null, name: entry.displayName, paidThrough: "Not connected", model: "—", status: { label: "Not set up", tone: "neutral" } });
  }
  return rows;
}

function windowsOf(source: ProviderAccessSource | undefined, now: number, base: "ok" | "info"): UsageWindowView[] {
  const usage = source?.usage;
  if (!usage) return [];
  if (usage.kind === "subscription_allowance") {
    if (usage.state !== "current" && usage.state !== "stale") return [];
    const windows = usage.windows ?? [{ id: "allowance", label: "Allowance", usedBasisPoints: usage.usedBasisPoints, resetsAt: usage.resetsAt }];
    return windows.map((window) => {
      const percent = window.usedBasisPoints / 100;
      // Only the window closest to its limit carries the reset time, so captions stay one line.
      const reset = percent >= 80 ? resetsIn(window.resetsAt, now)?.replace("resets in ", "resets ") : null;
      return { id: window.id, label: window.label, percent, tone: quotaTone(percent, base), caption: `${window.label} ${Math.round(percent)}%${reset ? ` · ${reset}` : ""}` };
    });
  }
  if (usage.kind === "managed_credit" && usage.limitMicrousd > 0) {
    const percent = (usage.remainingMicrousd / usage.limitMicrousd) * 100;
    return [{ id: "credit", label: "Credit", percent, tone: percent <= 0 ? "full" : "ok", caption: `${usd(usage.remainingMicrousd)} of ${usd(usage.limitMicrousd)} left` }];
  }
  if (usage.kind === "metered_api") {
    const spent = usage.observedUsageMicrousd;
    const balance = usage.providerBalance?.remainingMicrousd;
    const percent = balance !== undefined && balance + spent > 0 ? (spent / (balance + spent)) * 100 : Math.min(100, spent / 1_000_000);
    return [{ id: "spend", label: "Spend", percent, tone: "ok", caption: `${usd(spent)} this month` }];
  }
  return [];
}

function accountKind(account: ProviderAccount, source: ProviderAccessSource | undefined): string {
  if (account.authMethod === "api_key" || source?.fundingKind === "owner_api_key") return "API key";
  return "subscription";
}

/**
 * 5.5 Accounts: every account signed in on this computer across harnesses, with usage windows,
 * reset times and sign-in state, plus Matrix AI credit and harness-owned keys. `pool` ranks mark
 * fallback order; the harness's selected account reads "In use".
 */
export function accountRows(snapshot: ProviderSettingsSnapshot, now: number, ranks: Readonly<Record<string, number>> = {}): AccountRowView[] {
  const rows: AccountRowView[] = [];
  for (const account of snapshot.accounts) {
    const harnesses = snapshot.harnesses.filter((harness) => harness.accountIds.includes(account.id));
    const source = sourceOf(snapshot, account.accessSourceId);
    const signedIn = account.authState === "authenticated";
    const kinds = harnesses.map((harness) => harness.harness);
    const mark = kinds[0] ?? (account.providerId.startsWith("openai") ? "codex" : account.providerId === "anthropic" ? "claude" : account.providerId);
    const via = harnesses.length ? harnesses.map((harness) => HARNESS_PRODUCT[harness.harness] ?? harness.displayName).join(", ") : HARNESS_PRODUCT[mark] ?? account.providerId;
    const inUse = harnesses.filter((harness) => harness.selectedAccountId === account.id);
    const agents = inUse.reduce((sum, harness) => sum + harness.activeChatCount, 0);
    let status: Status;
    if (!signedIn) status = { label: account.authState === "authenticating" ? "Signing in" : "Sign in", tone: account.authState === "authenticating" ? "working" : "needs-you" };
    else if (inUse.length) status = { label: agents > 0 ? `In use · ${agents} agent${agents === 1 ? "" : "s"}` : "In use", tone: "info" };
    else if (ranks[account.id]) status = { label: `Fallback ${ranks[account.id]}`, tone: "neutral" };
    else status = { label: "Idle", tone: "neutral" };
    rows.push({
      id: account.id,
      name: account.displayName,
      mark,
      source: `${via} · ${accountKind(account, source)}`,
      windows: signedIn ? windowsOf(source, now, mark === "codex" ? "info" : "ok") : [],
      signedIn,
      harnesses: kinds,
      status,
      managed: false,
    });
  }
  for (const source of snapshot.accessSources) {
    if (source.kind === "matrix_gateway" && source.usage.kind === "managed_credit" && !rows.some((row) => row.id === source.id)) {
      if (rows.some((row) => row.managed)) continue;
      const rank = ranks[source.id] ?? ranks["matrix-ai-credit"];
      rows.push({
        id: source.id, name: "Matrix AI credit", mark: "matrix", source: "Any harness · managed",
        windows: windowsOf(source, now, "ok"), signedIn: true, harnesses: [], managed: true,
        status: rank ? { label: `Fallback ${rank}`, tone: "brand" } : source.readiness.state === "ready" ? { label: "Ready", tone: "done" } : { label: "Add credit", tone: "needs-you" },
      });
    }
    if (source.kind === "harness_profile" && source.harness) {
      const harnesses = snapshot.harnesses.filter((harness) => harness.accessSourceId === source.id).map((harness) => harness.harness);
      const via = (harnesses.length ? harnesses : [source.harness]).map((kind) => HARNESS_PRODUCT[kind] ?? kind).join(", ");
      rows.push({
        id: source.id, name: source.displayName, mark: source.harness, source: `${via} · ${source.fundingKind === "owner_api_key" ? "API key" : "account"}`,
        windows: windowsOf(source, now, "ok"), signedIn: source.readiness.state === "ready", harnesses: harnesses.length ? harnesses : [source.harness], managed: false,
        status: ranks[source.id] ? { label: `Fallback ${ranks[source.id]}`, tone: "neutral" } : source.readiness.state === "ready" ? { label: "Idle", tone: "neutral" } : { label: "Sign in", tone: "needs-you" },
      });
    }
  }
  return rows;
}

/** Fallback ranks (1-based) by account ref from a harness pool's enabled members. */
export function poolRanks(pool: AccountPool | null | undefined): Record<string, number> {
  const ranks: Record<string, number> = {};
  if (!pool) return ranks;
  [...pool.members].filter((member) => member.enabled).sort((a, b) => a.position - b.position)
    .forEach((member, index) => { ranks[member.accountRef] = index + 1; });
  return ranks;
}

/** Moves one item in an ordered list (keyboard ↑/↓ and drag). Out-of-range moves return the list unchanged. */
export function reorder<T>(items: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}
