import type { BillingDetails } from "@matrix-os/contracts/lifecycle";
import type { BillingStatus, Plugin, SystemInfo, UpdateCheck, UpdateChannel } from "./rest-api";

/** Pure derivations for the settings-rest pages; the pages only render these. */

// ---- System (3g.18) --------------------------------------------------------------------------

export interface ComputerVersionView {
  installed: string | null;
  available: string | null;
  channel: UpdateChannel;
  /** "latest" = checked and current; "available" = an update to install; "unknown" = the check failed. */
  state: "latest" | "available" | "unknown";
  managedByOwner: boolean;
}

export function computerVersion(info: SystemInfo | null, check: UpdateCheck | null, channel: UpdateChannel): ComputerVersionView {
  const installed = info?.release?.version ?? info?.runningVersion ?? info?.version ?? check?.installed?.version ?? null;
  const latest = check?.latest?.version ?? null;
  const failed = !check || check.error !== undefined && check.error !== null;
  const available = check?.updateAvailable && latest && latest !== installed ? latest : null;
  return {
    installed,
    available,
    channel,
    state: available ? "available" : failed ? "unknown" : "latest",
    managedByOwner: check?.managedByOwner === true,
  };
}

export function subscribedChannel(info: SystemInfo | null): UpdateChannel {
  return info?.updateChannel ?? info?.release?.channel ?? "stable";
}

// ---- Identity (3g.14): soul.md name ------------------------------------------------------------

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** The name the computer introduces itself with: frontmatter `name:`, else the first `# Heading`. */
export function soulName(text: string): string | null {
  const front = FRONTMATTER.exec(text);
  const fromFront = front?.[1]?.match(/^name:\s*["']?(.+?)["']?\s*$/m)?.[1];
  if (fromFront) return fromFront.trim().slice(0, 80);
  const body = front ? text.slice(front[0].length) : text;
  const heading = body.match(/^#\s+(.+?)\s*$/m)?.[1];
  return heading ? heading.trim().slice(0, 80) : null;
}

/** Plain text for a preview line: emphasis, code ticks and link targets dropped. */
function plainMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1");
}

/** The soul's first paragraph after frontmatter and the heading: what the page previews. */
export function soulPreview(text: string): string {
  const front = FRONTMATTER.exec(text);
  const body = (front ? text.slice(front[0].length) : text).replace(/^#\s+.*$/m, "");
  const paragraph = body.split(/\r?\n\s*\r?\n/).map((part) => part.replace(/\s+/g, " ").trim()).find((part) => part.length > 0 && !part.startsWith("#"));
  return paragraph ? plainMarkdown(paragraph).slice(0, 400) : "";
}

/** Renames in place: frontmatter `name:` when present, else the first heading, else a new heading on top. */
export function renameSoul(text: string, name: string): string {
  const clean = name.replace(/[\r\n]+/g, " ").trim().slice(0, 80);
  if (!clean) return text;
  const front = FRONTMATTER.exec(text);
  if (front && /^name:/m.test(front[1] ?? "")) {
    const nextFront = (front[1] ?? "").replace(/^name:.*$/m, `name: ${clean}`);
    return text.replace(FRONTMATTER, `---\n${nextFront}\n---\n`);
  }
  const head = front ? front[0] : "";
  const body = front ? text.slice(head.length) : text;
  if (/^#\s+.+$/m.test(body)) return head + body.replace(/^#\s+.+$/m, `# ${clean}`);
  return `${head}# ${clean}\n\n${body}`;
}

// ---- Billing (3g.16), read-only ------------------------------------------------------------------

const PLAN_LABEL: Record<string, string> = { matrix_starter: "Starter", matrix_builder: "Builder", matrix_max: "Max", matrix_free: "Free", internal: "Internal" };
const PLAN_USD: Record<string, number> = { matrix_starter: 20, matrix_builder: 100, matrix_max: 200, matrix_free: 0 };

export interface PlanView {
  label: string;
  /** "Current" on an active plan, else the state to act on. */
  pill: { label: string; tone: "brand" | "done" | "needs-you" | "failed" | "neutral" };
  line: string;
  canManage: boolean;
}

function money(amountMinor: number, currency: string, cents = false): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase(), minimumFractionDigits: cents || amountMinor % 100 !== 0 ? 2 : 0, maximumFractionDigits: 2 }).format(amountMinor / 100);
  } catch (error: unknown) {
    if (!(error instanceof RangeError)) throw error;
    return `${(amountMinor / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

export function planView(status: BillingStatus | null, details: BillingDetails | null): PlanView | null {
  const entitlement = status?.entitlement;
  if (!entitlement) return null;
  const label = PLAN_LABEL[entitlement.planSlug] ?? "Matrix";
  const parts: string[] = [];
  const price = entitlement.recurringPrice;
  if (price) parts.push(`${money(price.unitAmountMinor * price.quantity, price.currency)} / ${price.interval === "annual" ? "year" : "month"}`);
  else if (PLAN_USD[entitlement.planSlug] !== undefined) parts.push(PLAN_USD[entitlement.planSlug] === 0 ? "Free" : `$${PLAN_USD[entitlement.planSlug]} / month`);
  parts.push("Main computer");
  if (entitlement.runtimePlacement) parts.push(entitlement.runtimePlacement.countryLabel);
  if (details?.renewsAt) parts.push(`renews ${dayFormat.format(new Date(details.renewsAt))}`);
  else if (entitlement.status === "trialing" && entitlement.trialEndsAt) parts.push(`trial ends ${dayFormat.format(new Date(entitlement.trialEndsAt))}`);
  const pill: PlanView["pill"] =
    entitlement.status === "active" ? { label: "Current", tone: "brand" }
      : entitlement.status === "trialing" ? { label: "Trial", tone: "done" }
        : entitlement.status === "past_due" || entitlement.status === "unpaid" ? { label: "Payment due", tone: "failed" }
          : entitlement.status === "canceled" || entitlement.status === "ended" ? { label: "Ended", tone: "neutral" }
            : { label: "Not active", tone: "needs-you" };
  return { label, pill, line: parts.join(" · "), canManage: entitlement.portalAvailable };
}

export function cardLine(details: BillingDetails | null): { title: string; sub: string } | null {
  const card = details?.paymentMethod;
  if (!card) return null;
  const brand = card.brand ? card.brand[0]!.toUpperCase() + card.brand.slice(1) : "Card";
  return { title: `${brand} •••• ${card.last4}`, sub: `Expires ${String(card.expMonth).padStart(2, "0")}/${String(card.expYear).slice(-2)}` };
}

const longDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const INVOICE_STATUS: Record<string, { label: string; tone: "done" | "needs-you" | "neutral" | "failed" }> = {
  paid: { label: "Paid", tone: "done" }, open: { label: "Due", tone: "needs-you" }, draft: { label: "Draft", tone: "neutral" },
  void: { label: "Void", tone: "neutral" }, uncollectible: { label: "Failed", tone: "failed" },
};

export interface InvoiceView { id: string; date: string; line: string; status: { label: string; tone: "done" | "needs-you" | "neutral" | "failed" }; pdfUrl: string | null }

export function invoiceViews(details: BillingDetails | null): InvoiceView[] {
  return (details?.invoices ?? []).map((invoice) => ({
    id: invoice.id,
    date: longDay.format(new Date(invoice.createdAt)),
    line: [money(invoice.amountMinor, invoice.currency, true), invoice.description].filter(Boolean).join(" · "),
    status: INVOICE_STATUS[invoice.status] ?? { label: invoice.status, tone: "neutral" },
    pdfUrl: invoice.pdfUrl,
  }));
}

// ---- Views & plugins (21.2) -------------------------------------------------------------------

export interface ViewRowInput { tier: "builtin" | "first_party" | "sandboxed"; publisher: string; publisherVerified: boolean; version: string; permissions: readonly unknown[]; state: string; killReason?: string | undefined }

/** Figma 21.2 tags: Built-in, First-party, Sandboxed; a verified third party with no sandbox is "Trusted · full access". */
export function viewTag(view: ViewRowInput): { label: string; tone: "neutral" | "info" | "needs-you" | "failed" } {
  if (view.state === "killed") return { label: "Stopped by Matrix", tone: "failed" };
  if (view.state === "crashed") return { label: "Crashed", tone: "failed" };
  if (view.tier === "builtin") return { label: "Built-in", tone: "neutral" };
  if (view.tier === "first_party") return { label: "First-party", tone: "info" };
  return { label: "Sandboxed", tone: "neutral" };
}

export function viewLine(view: ViewRowInput): string {
  if (view.tier === "builtin") return "Built-in";
  const parts = [`${view.publisher}${view.publisherVerified && view.tier !== "first_party" ? " (verified)" : ""}`, `v${view.version}`];
  if (view.state === "update_available") parts.push("update available");
  else if (view.tier === "first_party") parts.push("up to date");
  if (view.tier === "sandboxed") parts.push(`${view.permissions.length} ${view.permissions.length === 1 ? "permission" : "permissions"}`);
  return parts.join(" · ");
}

// ---- Appearance skins (3g.13) ------------------------------------------------------------------

export type SkinKind = "xp" | "win11" | "agents-first";
export interface Skin { id: string; name: string; description: string; sandboxed: boolean; kind: SkinKind }

/** Skins and sandboxed layouts from the computer's view registry (`views.list`); built-ins are not skins. */
export function skinsFromViews(items: readonly { id: string; title: string; description: string; tier: string; skin: boolean; state: string }[]): Skin[] {
  return items
    .filter((view) => view.tier !== "builtin" && view.state !== "killed" && (view.skin || view.tier === "sandboxed"))
    .map((view) => ({
      id: view.id, name: view.title, description: view.description, sandboxed: view.tier === "sandboxed",
      kind: view.tier === "sandboxed" ? "agents-first" : view.id.includes("xp") ? "xp" : "win11",
    }));
}

// ---- Plugins (17.6) --------------------------------------------------------------------------

const CONTRIBUTION_NAMES: Record<string, [string, string]> = {
  channels: ["channel", "channels"], tools: ["tool", "tools"], hooks: ["hook", "hooks"],
  skills: ["skill", "skills"], routes: ["route", "routes"], services: ["service", "services"],
};

/** "Workspace · v0.1.0 · 1 channel": where it came from, its version and what it adds. */
export function pluginLine(plugin: Plugin): string {
  const origin = plugin.origin ? plugin.origin[0]!.toUpperCase() + plugin.origin.slice(1) : "Plugin";
  const adds = Object.entries(plugin.contributions ?? {})
    .filter(([, count]) => typeof count === "number" && count > 0)
    .map(([kind, count]) => `${count} ${CONTRIBUTION_NAMES[kind]?.[count === 1 ? 0 : 1] ?? kind}`);
  return [origin, `v${plugin.version}`, ...(adds.length ? [adds.join(", ")] : plugin.description ? [plugin.description] : [])].join(" · ");
}
