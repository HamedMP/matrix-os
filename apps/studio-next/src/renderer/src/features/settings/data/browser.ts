import { z } from "zod/v4";
import { callOp } from "./prefs-api";

/**
 * Settings › Browser (20.7 + 84.16) over the computer's `browser.*` operations, called by name
 * (`browser.settings.*` is not in this branch's contracts yet). Schemas are lenient on extra fields
 * so a newer gateway never blanks the page; the fields we show are strict.
 */
const Mode = z.enum(["risky", "every_action"]);

export const BrowserPreferencesSchema = z.object({
  defaultRoute: z.enum(["project", "this_mac", "ask"]),
  onRouteLost: z.enum(["ask", "this_mac"]),
  allowStreamed: z.boolean(),
  agentsCanDrive: z.boolean(),
  saveDownloadsTo: z.enum(["routing", "this_mac"]),
  revision: z.number().int().nonnegative(),
}).passthrough();
export type BrowserPreferences = z.infer<typeof BrowserPreferencesSchema>;

const ProfileSchema = z.object({
  computerId: z.string().max(128),
  computerName: z.string().max(64).optional(),
  kind: z.string().max(32).optional(),
  profile: z.string().max(64).optional(),
  signIns: z.number().int().nonnegative().optional(),
  bytes: z.number().nonnegative().optional(),
}).passthrough();
export type BrowserProfile = z.infer<typeof ProfileSchema>;

const SettingsSchema = z.object({ profiles: z.array(ProfileSchema).max(32), preferences: BrowserPreferencesSchema });
export type BrowserSettings = z.infer<typeof SettingsSchema>;

const AccessSchema = z.object({
  computerId: z.string().max(128),
  state: z.enum(["unset", "allowed", "denied"]),
  mode: Mode,
  windowsInUse: z.number().int().nonnegative(),
  windowCap: z.number().int().positive(),
  revision: z.number().int().nonnegative(),
  computerName: z.string().max(64).optional(),
  computerKind: z.string().max(48).optional(),
  queued: z.number().int().nonnegative().optional(),
  online: z.boolean().optional(),
}).passthrough();
export type BrowserAccess = z.infer<typeof AccessSchema>;
const AccessListSchema = z.object({ computers: z.array(AccessSchema).max(64), mode: Mode });
export type BrowserAccessList = z.infer<typeof AccessListSchema>;

const PreapprovalGroupSchema = z.object({
  rabbitId: z.string().max(128),
  routineId: z.string().max(128),
  rabbitName: z.string().max(64),
  routineName: z.string().max(80),
  items: z.array(z.object({ origin: z.string().max(253), actionClass: z.string().max(40) }).passthrough()).max(16),
}).passthrough();
export type PreapprovalGroup = z.infer<typeof PreapprovalGroupSchema>;
const PreapprovalsSchema = z.object({ groups: z.array(PreapprovalGroupSchema).max(256) });

export const browserApi = {
  settings: () => callOp("browser.settings.get", {}, SettingsSchema),
  setPreferences: (baseRevision: number, change: Partial<Omit<BrowserPreferences, "revision">>) =>
    callOp("browser.settings.set", { ...change, baseRevision }, BrowserPreferencesSchema),
  access: () => callOp("browser.agentAccess.list", {}, AccessListSchema),
  setAccess: (row: BrowserAccess, allowed: boolean, mode: BrowserAccess["mode"]) =>
    callOp("browser.agentAccess.set", { computerId: row.computerId, state: allowed ? "allowed" : "denied", mode, baseRevision: row.revision }, AccessSchema),
  setMode: (mode: BrowserAccess["mode"]) => callOp("browser.agentAccess.setMode", { mode }, AccessListSchema),
  preapprovals: () => callOp("browser.preapprovals.list", {}, PreapprovalsSchema),
  revoke: (group: PreapprovalGroup) => callOp("browser.preapprovals.revoke", { rabbitId: group.rabbitId, routineId: group.routineId }, PreapprovalsSchema),
};

/** "Submit forms on web.dev · Download from vercel.com": one phrase per action class and origin. */
export function preapprovalSummary(group: PreapprovalGroup): string {
  const verb: Record<string, string> = { submit: "Submit forms on", download: "Download from", purchase: "Buy on", send: "Send from", delete: "Delete on" };
  return group.items.slice(0, 4).map((item) => `${verb[item.actionClass] ?? "Act on"} ${item.origin}`).join(" · ");
}

/** "Starter · 2/2 windows · 1 queued", "· offline" when the computer is away. */
export function accessCaption(row: BrowserAccess): string {
  const parts = [row.computerKind, `${row.windowsInUse}/${row.windowCap} windows`];
  if (row.queued) parts.push(`${row.queued} queued`);
  if (row.online === false) parts.push("offline");
  return parts.filter(Boolean).join(" · ");
}

export function formatBytes(bytes: number | undefined): string | null {
  if (bytes === undefined) return null;
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}
