import { z } from "zod/v4";

/**
 * M19 "Pair a computer" on Native and Web Mobile (spec 2798 §3.3, §5.2, §6.2).
 * The phone only ever holds the 8-character user code from `matrix join`; the
 * pairing link carries the code and an opaque session handle, never a credential.
 */

const CODE = /^[A-Z0-9]{8}$/;
/** Origins a pairing QR may come from; anything else is refused. */
const PAIRING_ORIGINS = new Set(["https://app.matrix-os.com", "https://matrix-os.com"]);

export function computeEnrollmentPath(action: "lookup" | "approve" | "deny"): string {
  switch (action) {
    case "lookup": return "/api/auth/compute-enrollments/lookup";
    case "approve": return "/api/auth/compute-enrollments/approve";
    case "deny": return "/api/auth/compute-enrollments/deny";
  }
}

/** "k7m4 p9q2" or "K7M4-P9Q2" → "K7M4P9Q2"; null unless it is exactly 8 letters or digits. */
export function normalizePairingCode(input: string): string | null {
  const compact = input.slice(0, 32).replace(/[\s-]/g, "").toUpperCase();
  return CODE.test(compact) ? compact : null;
}

/** The code as people read it: "K7M4-P9Q2". Partial input is shown as typed. */
export function formatPairingCode(code: string): string {
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** The code inside a scanned pairing link (`…/pair?code=` or `matrixos://pair?code=`), or null. */
export function pairingQrCode(scanned: string): string | null {
  let url: URL;
  try {
    url = new URL(scanned.slice(0, 2048));
  } catch (error: unknown) {
    if (error instanceof TypeError) return null;
    throw error;
  }
  const nativeLink = url.protocol === "matrixos:" && url.hostname === "pair";
  const webLink = PAIRING_ORIGINS.has(url.origin) && url.pathname === "/pair";
  if (!nativeLink && !webLink) return null;
  return normalizePairingCode(url.searchParams.get("code") ?? "");
}

export const EnrollmentLookupSchema = z.object({
  userCode: z.string().min(8).max(9),
  hostname: z.string().min(1).max(64),
  os: z.string().min(1).max(64),
  arch: z.string().min(1).max(16),
  // Display only; older CLIs do not report it (WS-15 adds host.cpus).
  cpus: z.number().int().min(1).max(1024).optional(),
  ramGb: z.number().min(0).max(65_536),
  diskFreeGb: z.number().min(0).max(1_000_000),
  nonRoot: z.boolean(),
  footprint: z.enum(["lightweight", "full"]),
  transport: z.enum(["tailscale", "ssh", "desktop_link", "tunnel"]),
  endpointHint: z.string().max(64).optional(),
  fingerprint: z.string().min(8).max(128),
  requesterPrefix: z.string().max(64),
  requestedAt: z.string().max(40),
  expiresAt: z.string().max(40),
  /** Present when the computer asks for a managed Matrix network key (WS-15); ordinary Tailscale/SSH requests omit it. */
  networkMode: z.literal("matrix_headscale").optional(),
  /** With networkMode: false means the managed network is only offered (approving without consent keeps the computer on its own Tailscale); true or absent means the computer asked for it. */
  networkModeRequired: z.boolean().optional(),
}).strict();
export type EnrollmentLookup = z.infer<typeof EnrollmentLookupSchema>;

const TRANSPORT: Record<EnrollmentLookup["transport"], string> = { tailscale: "Tailscale", ssh: "SSH", desktop_link: "Desktop link", tunnel: "Tunnel" };

/** The M19.2 rows, in the frame's order. */
export function pairingSummary(lookup: EnrollmentLookup): { label: string; value: string }[] {
  return [
    { label: "Mode", value: lookup.footprint === "full" ? "Full Matrix · Free" : "Compute node · Free" },
    { label: "System", value: `${lookup.os} · ${lookup.arch} · ${lookup.nonRoot ? "non-root" : "runs as root"}` },
    { label: "Hardware", value: [lookup.cpus ? `${lookup.cpus}c` : null, `${lookup.ramGb} GB RAM`, `${lookup.diskFreeGb} GB free`].filter(Boolean).join(" · ") },
    { label: "Reachability", value: lookup.endpointHint ? `${TRANSPORT[lookup.transport]} · ${lookup.endpointHint}` : TRANSPORT[lookup.transport] },
    { label: "Host key", value: lookup.fingerprint },
    { label: "Requested from", value: lookup.requesterPrefix },
  ];
}

/** M19.2 consent shown, unchecked, before approving a managed-network request. */
export const MATRIX_NETWORK_CONSENT = "Connect this computer to your Matrix network so it can reach your other computers.";

/** The consent shows whenever the managed network is offered or asked for. */
export function needsNetworkConsent(lookup: Pick<EnrollmentLookup, "networkMode">): boolean {
  return lookup.networkMode === "matrix_headscale";
}

/** Approve needs the tick only when the computer asked for the managed network (absent means asked, as first agreed). */
export function networkConsentRequired(lookup: Pick<EnrollmentLookup, "networkMode" | "networkModeRequired">): boolean {
  return needsNetworkConsent(lookup) && lookup.networkModeRequired !== false;
}

/** Under an optional offer: approving unticked is the ordinary "use my own Tailscale" approval. */
export const OWN_TAILSCALE_HINT = "Leave this off to keep it on your own Tailscale.";

/**
 * The Approve or Deny body. Approve repeats `networkMode` only for a managed request the owner
 * consented to; sending it for Tailscale/SSH, or omitting it on a managed request, is a 409.
 */
export function enrollmentDecisionBody(
  userCode: string,
  decision: "approve" | "deny",
  lookup: Pick<EnrollmentLookup, "networkMode"> | null,
  consented: boolean,
): { userCode: string; networkMode?: "matrix_headscale" } {
  if (decision === "approve" && lookup && needsNetworkConsent(lookup) && consented) return { userCode, networkMode: "matrix_headscale" };
  return { userCode };
}
