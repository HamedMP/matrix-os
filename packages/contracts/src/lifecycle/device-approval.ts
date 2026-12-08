import { z } from "zod/v4";

/**
 * What the device-approval page shows about the client asking to sign in
 * (spec 2792 LC-2, Figma L2.5 3182:121248). Sent by the client when it asks
 * for a device code; every string is bounded and the page escapes it.
 */
export const DEVICE_CLIENT_KINDS = ["cli", "electron_desktop", "native_mobile"] as const;
export type DeviceClientKind = (typeof DEVICE_CLIENT_KINDS)[number];

const Label = z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N} ._:@()/+-]+$/u);

export const DeviceClientMetadataSchema = z.object({
  kind: z.enum(DEVICE_CLIENT_KINDS),
  /** The command or app ("matrix login"). */
  label: Label.optional(),
  /** The computer's own name ("ava-mbp"). */
  hostLabel: Label.optional(),
}).strict();
export type DeviceClientMetadata = z.infer<typeof DeviceClientMetadataSchema>;

export const DEVICE_CLIENT_KIND_LABELS: Readonly<Record<DeviceClientKind, string>> = {
  cli: "Matrix CLI",
  electron_desktop: "Electron Desktop",
  native_mobile: "Native Mobile",
};

/** Coarse request origin: IPv4 /24 ("203.0.113.0/24") or IPv6 /48; null for anything else. */
export function coarseIpPrefix(ip: string | null | undefined): string | null {
  const value = ip?.trim();
  if (!value || value.length > 64) return null;
  const v4 = value.replace(/^::ffff:/i, "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const octets = v4.slice(1, 4).map(Number);
    if (octets.some((octet) => octet > 255) || Number(v4[4]) > 255) return null;
    return `${octets.join(".")}.0/24`;
  }
  if (!value.includes(":") || !/^[0-9a-f:]+$/i.test(value)) return null;
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  if (groups.length !== 8 || groups.some((group) => group.length === 0 || group.length > 4)) return null;
  return `${groups.slice(0, 3).map((group) => parseInt(group, 16).toString(16)).join(":")}::/48`;
}

/** The approval page's view of a pending code. */
export const DeviceApprovalDetailsSchema = z.object({
  clientKind: z.enum(DEVICE_CLIENT_KINDS).nullable(),
  clientLabel: z.string().max(64).nullable(),
  hostLabel: z.string().max(64).nullable(),
  requestedAt: z.iso.datetime(),
  ipPrefix: z.string().max(64).nullable(),
}).strict();
export type DeviceApprovalDetails = z.infer<typeof DeviceApprovalDetailsSchema>;
