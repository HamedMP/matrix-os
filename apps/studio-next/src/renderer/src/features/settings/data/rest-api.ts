import { BillingDetailsSchema, type BillingDetails } from "@matrix-os/contracts/lifecycle";
import { z } from "zod/v4";
import { currentBearer } from "@/platform/client";

/**
 * Account, Billing, Organization, System and Identity pages (settings-rest). The renderer calls
 * its own origin; the dev server or studio:// forwards `/api`, `/files` and `/billing` to the door,
 * which sends platform paths to the platform and the rest to the computer. Every call has a
 * deadline, the Matrix bearer and Zod at the boundary; raw server text never reaches the UI.
 */

export type RestErrorCode = "signed_out" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable" | "rate_limited";

export class RestError extends Error {
  constructor(readonly code: RestErrorCode, readonly status = 0) {
    super(code);
    this.name = "RestError";
  }
}

export function restCode(status: number): RestErrorCode {
  if (status === 401) return "signed_out";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409 || status === 412) return "conflict";
  if (status === 400 || status === 413 || status === 422) return "invalid";
  if (status === 429) return "rate_limited";
  return "unavailable";
}

type Init = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; text?: string; timeoutMs?: number };

async function send(path: string, init: Init): Promise<Response> {
  let response: Response;
  try {
    const token = await currentBearer();
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (init.body !== undefined) headers["content-type"] = "application/json";
    if (init.text !== undefined) headers["content-type"] = "text/markdown; charset=utf-8";
    response = await fetch(path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : init.text !== undefined ? { body: init.text } : {}),
      signal: AbortSignal.timeout(init.timeoutMs ?? 10_000),
    });
  } catch (error: unknown) {
    console.warn("[settings] request failed", path.split("?")[0], error instanceof Error ? error.name : typeof error);
    throw new RestError("unavailable");
  }
  if (!response.ok) throw new RestError(restCode(response.status), response.status);
  return response;
}

export async function getJson<T>(path: string, schema: z.ZodType<T>, init: Init = {}): Promise<T> {
  const response = await send(path, init);
  let json: unknown;
  try {
    json = await response.json();
  } catch (error: unknown) {
    console.warn("[settings] response was not JSON", path.split("?")[0], error instanceof Error ? error.name : typeof error);
    throw new RestError("unavailable", response.status);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    console.warn("[settings] response did not match", path.split("?")[0], parsed.error.issues.slice(0, 2).map((issue) => issue.path.join(".")));
    throw new RestError("unavailable", response.status);
  }
  return parsed.data;
}

/** Short, safe copy for an error. */
export function restErrorCopy(error: unknown, what: string): string {
  const code = error instanceof RestError ? error.code : "unavailable";
  switch (code) {
    case "signed_out": return `Sign in again to see ${what}.`;
    case "forbidden": return `You can't change ${what} here.`;
    case "conflict": return "Changed somewhere else. Showing the latest.";
    case "rate_limited": return "Too many tries. Wait a moment.";
    case "invalid": return "Check the details and try again.";
    default: return `Couldn't reach ${what}. Try again in a moment.`;
  }
}

// ---- System (3g.18): /api/system/info and /api/system/update ----------------------------------

export const UPDATE_CHANNELS = ["stable", "beta", "canary", "dev"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];
const Channel = z.enum(UPDATE_CHANNELS);
const Version = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

export const SystemInfoSchema = z.object({
  version: Version.optional().catch(undefined),
  runningVersion: Version.optional().catch(undefined),
  updateChannel: Channel.optional().catch(undefined),
  release: z.object({ version: Version.optional().catch(undefined), channel: Channel.optional().catch(undefined) }).passthrough().optional().catch(undefined),
  runtime: z.object({ handle: z.string().max(64).optional(), runtimeSlot: z.string().max(64).optional() }).passthrough().optional().catch(undefined),
  startedAt: z.string().max(40).optional().catch(undefined),
}).passthrough();
export type SystemInfo = z.infer<typeof SystemInfoSchema>;

export const UpdateCheckSchema = z.object({
  channel: Channel.optional().catch(undefined),
  installed: z.object({ version: Version.optional().catch(undefined) }).passthrough().nullable().optional().catch(null),
  latest: z.object({ version: Version.optional().catch(undefined) }).passthrough().nullable().optional().catch(null),
  updateAvailable: z.boolean().optional().catch(false),
  managedByOwner: z.boolean().optional().catch(false),
  /** Present when the release index could not be read; never shown verbatim. */
  error: z.unknown().optional(),
  installError: z.unknown().optional(),
}).passthrough();
export type UpdateCheck = z.infer<typeof UpdateCheckSchema>;

export function fetchSystemInfo(): Promise<SystemInfo> {
  return getJson("/api/system/info", SystemInfoSchema);
}

export function fetchUpdateCheck(channel: UpdateChannel): Promise<UpdateCheck> {
  return getJson(`/api/system/update?channel=${channel}`, UpdateCheckSchema, { timeoutMs: 20_000 });
}

/** Starts installing the latest release on `channel` (202). The computer restarts its services when done. */
export async function startSystemUpdate(channel: UpdateChannel): Promise<void> {
  await getJson("/api/system/update", z.unknown(), { method: "POST", body: { channel } });
}

// ---- Identity (3g.14): /api/identity and the owner's soul.md -----------------------------------

export const IdentitySchema = z.object({
  handle: z.string().max(64).optional().catch(undefined),
  displayName: z.string().max(120).optional().catch(undefined),
  createdAt: z.string().max(40).optional().catch(undefined),
}).passthrough();
export type Identity = z.infer<typeof IdentitySchema>;

export function fetchIdentity(): Promise<Identity> {
  return getJson("/api/identity", IdentitySchema);
}

/** The gateway caps soul.md at 16 KiB UTF-8. */
export const SOUL_MAX_BYTES = 16 * 1024;
const SOUL_PATH = "/files/system/soul.md";

export async function fetchSoul(): Promise<string> {
  const response = await send(SOUL_PATH, {});
  const text = await response.text();
  return text.slice(0, SOUL_MAX_BYTES * 2);
}

/** `PUT /files/system/soul.md`: the gateway writes it atomically and refuses control characters. */
export async function saveSoul(text: string): Promise<void> {
  if (new TextEncoder().encode(text).length > SOUL_MAX_BYTES) throw new RestError("invalid", 413);
  await send(SOUL_PATH, { method: "PUT", text });
}

// ---- Billing (3g.16), read-only: /billing/status and /billing/details -------------------------

const PlanSlug = z.string().max(40);
export const BillingStatusSchema = z.object({
  entitlement: z.object({
    source: z.string().max(20),
    planSlug: PlanSlug,
    status: z.string().max(20),
    portalAvailable: z.boolean().catch(false),
    billingInterval: z.enum(["monthly", "annual"]).nullable().catch(null),
    recurringPrice: z.object({
      unitAmountMinor: z.number().int().nonnegative(),
      currency: z.string().regex(/^[a-z]{3}$/),
      interval: z.enum(["monthly", "annual"]),
      quantity: z.number().int().positive().catch(1),
    }).passthrough().nullable().catch(null),
    runtimePlacement: z.object({ label: z.string().max(128), countryLabel: z.string().max(64) }).passthrough().nullable().catch(null),
    trialEndsAt: z.string().max(40).nullable().catch(null),
    gracePeriodEndsAt: z.string().max(40).nullable().catch(null),
  }).passthrough().nullable(),
  access: z.object({ reason: z.string().max(40) }).passthrough(),
}).passthrough();
export type BillingStatus = z.infer<typeof BillingStatusSchema>;

export function fetchBillingStatus(): Promise<BillingStatus> {
  return getJson("/billing/status?trialOfferVersion=2", BillingStatusSchema, { timeoutMs: 15_000 });
}

export function fetchBillingDetails(cursor?: string | null): Promise<BillingDetails> {
  const query = cursor && /^[A-Za-z0-9_]{1,64}$/.test(cursor) ? `?cursor=${cursor}` : "";
  return getJson(`/billing/details${query}`, BillingDetailsSchema, { timeoutMs: 15_000 });
}

const PortalSchema = z.object({ url: z.url({ protocol: /^https$/ }).max(2048) });

/** A Stripe customer-portal session for card and plan changes (no checkout is started here). */
export async function openBillingPortal(): Promise<string> {
  return (await getJson("/billing/portal", PortalSchema, { method: "POST", body: {}, timeoutMs: 15_000 })).url;
}

// ---- Plugins (17.6): GET /api/plugins (read-only list of loaded plugins) -------------------------

const Count = z.number().int().nonnegative().catch(0);
export const PluginSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().max(120).catch(""),
  version: z.string().max(40).catch("0.0.0"),
  description: z.string().max(400).optional().catch(undefined),
  origin: z.string().max(40).catch("workspace"),
  status: z.string().max(40).catch("unknown"),
  contributions: z.object({ tools: Count, hooks: Count, channels: Count, routes: Count, services: Count, skills: Count }).partial().catch({}),
}).passthrough();
export type Plugin = z.infer<typeof PluginSchema>;

export function fetchPlugins(): Promise<Plugin[]> {
  return getJson("/api/plugins", z.array(PluginSchema).max(200));
}

// ---- Organization (3g.17): platform organization management (admins only) -------------------

const ORG_ID = /^[A-Za-z0-9_-]{1,128}$/;
const ACTOR_ID = /^[A-Za-z0-9_:.-]{1,200}$/;
const MutationOk = z.object({ ok: z.literal(true) }).passthrough();
export type OrgRole = "org:admin" | "org:member";

function orgPath(organizationId: string, rest = ""): string {
  if (!ORG_ID.test(organizationId)) throw new RestError("invalid");
  return `/api/organizations/${encodeURIComponent(organizationId)}${rest}`;
}

export async function renameOrganization(organizationId: string, name: string): Promise<void> {
  const clean = name.trim().slice(0, 200);
  if (!clean) throw new RestError("invalid");
  await getJson(orgPath(organizationId), MutationOk, { method: "PATCH", body: { name: clean } });
}

export async function setMemberRole(organizationId: string, actorId: string, role: OrgRole): Promise<void> {
  if (!ACTOR_ID.test(actorId)) throw new RestError("invalid");
  await getJson(orgPath(organizationId, `/members/${encodeURIComponent(actorId)}`), MutationOk, { method: "PATCH", body: { role } });
}

export async function removeMember(organizationId: string, actorId: string): Promise<void> {
  if (!ACTOR_ID.test(actorId)) throw new RestError("invalid");
  await getJson(orgPath(organizationId, `/members/${encodeURIComponent(actorId)}`), MutationOk, { method: "DELETE" });
}
