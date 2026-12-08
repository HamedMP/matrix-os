import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

/**
 * Where a routed browser tab may connect from the routing computer (spec 2787
 * "Routed egress", program decision Q6): public internet, private ranges and
 * non-system loopback, owner only. Never cloud metadata, link-local,
 * multicast/broadcast, SMTP, or the computer's own system services.
 *
 * The name is resolved once and the connection goes to that exact address
 * (DNS pinning), so a rebinding name cannot swap in a denied address later.
 */

const DENIED = new BlockList();
DENIED.addSubnet("0.0.0.0", 8, "ipv4");
DENIED.addSubnet("169.254.0.0", 16, "ipv4"); // link-local incl. 169.254.169.254 metadata
DENIED.addSubnet("100.100.100.200", 32, "ipv4"); // Alibaba metadata
DENIED.addSubnet("224.0.0.0", 4, "ipv4");
DENIED.addSubnet("240.0.0.0", 4, "ipv4");
DENIED.addSubnet("::", 128, "ipv6");
DENIED.addSubnet("fe80::", 10, "ipv6");
DENIED.addSubnet("ff00::", 8, "ipv6");
DENIED.addAddress("fd00:ec2::254", "ipv6"); // AWS IPv6 metadata

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

const DENIED_PORTS = new Set([25, 465, 587]);
/**
 * System and Matrix services on the routing computer itself; dev servers on other loopback ports
 * stay reachable. Matrix's own: browser stack (Xvnc 6901, supervisor 8730, Chrome CDP 9222),
 * code-server (8787, and its unauthenticated upstream 8788), the Matrix Connect tunnel (8790),
 * cloudflared metrics (20241), and the agent listeners whose launchers fix their port: the
 * OpenClaw gateway (18789, host-bin/matrix-openclaw-gateway) and the Hermes dashboard (9119,
 * host-bin/matrix-hermes-dashboard); see distro/customer-vps and scripts/install-server.sh.
 * Ports a launcher reads from the environment arrive through `selfPorts` (`reservedSelfPorts`).
 *
 * The nginx in front of them is reserved too, or a routed tab would reach the gateway and
 * code-server through it with the ingress's own credentials: 80 (scripts/install-server.sh,
 * every access mode) and 443 (distro/customer-vps/cloud-init.yaml). A test reads those files'
 * `listen` directives, so a new ingress port fails it until it is added here. The cost: a
 * site the owner serves on this computer's own port 80 or 443 cannot be opened in a routed tab.
 */
export const SYSTEM_LOOPBACK_PORTS: ReadonlySet<number> = new Set([22, 80, 443, 5432, 6379, 2019, 9090, 6901, 8730, 9222, 8787, 8788, 8790, 20241, 18789, 9119]);

/**
 * The listeners whose port the host launchers take from the environment, as
 * configured on this computer: the gateway (`PORT`), the shell (`SHELL_PORT`, the
 * name host-bin/matrix-shell reads; `MATRIX_SHELL_PORT` is the older name) and
 * code-server with its upstream. A missing or unusable value means the launcher's default.
 */
export function reservedSelfPorts(env: Readonly<Record<string, string | undefined>>): number[] {
  const port = (fallback: number, ...values: Array<string | undefined>) => {
    for (const value of values) {
      const parsed = Number(value?.trim() || Number.NaN);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65_535) return parsed;
    }
    return fallback;
  };
  return [
    port(4000, env.PORT),
    port(3000, env.SHELL_PORT, env.MATRIX_SHELL_PORT),
    port(8787, env.MATRIX_CODE_SERVER_PORT),
    port(8788, env.MATRIX_CODE_SERVER_UPSTREAM_PORT),
  ];
}
const LOOKUP_TIMEOUT_MS = 3_000;

export type EgressDecision =
  | { ok: true; address: string; family: 4 | 6 }
  | { ok: false; reason: "denied" | "unreachable" };

export interface EgressPolicyOptions {
  /** The gateway's own port(s): never reachable through a route. */
  selfPorts: readonly number[];
  resolve?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  /** This computer's own addresses (every interface); defaults to the live interface list. */
  ownAddresses?: () => Iterable<string>;
}

function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((entries) => (entries ?? []).map((entry) => entry.address.toLowerCase()));
}

function unmapped(address: string): string {
  return address.toLowerCase().startsWith("::ffff:") && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
}

export function isDeniedAddress(address: string, port: number, selfPorts: readonly number[], ownAddresses: ReadonlySet<string> = new Set()): boolean {
  const plain = unmapped(address);
  const family = isIP(plain);
  if (family === 0) return true;
  const type = family === 4 ? "ipv4" : "ipv6";
  if (DENIED.check(plain, type)) return true;
  // The computer's own services are off limits through loopback AND through its LAN/public addresses.
  const self = LOOPBACK.check(plain, type) || ownAddresses.has(plain.toLowerCase());
  if (self && (SYSTEM_LOOPBACK_PORTS.has(port) || selfPorts.includes(port))) return true;
  return false;
}

export function createEgressPolicy(options: EgressPolicyOptions) {
  const resolve = options.resolve ?? (async (host: string) => {
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("lookup timeout")), LOOKUP_TIMEOUT_MS).unref());
    return Promise.race([lookup(host, { all: true, verbatim: true }), timeout]);
  });

  return async function decide(host: string, port: number): Promise<EgressDecision> {
    if (DENIED_PORTS.has(port)) return { ok: false, reason: "denied" };
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    let addresses: Array<{ address: string; family: number }>;
    if (isIP(bare)) addresses = [{ address: bare, family: isIP(bare) }];
    else {
      try {
        addresses = await resolve(bare);
      } catch (error: unknown) {
        console.warn("[browser-route] Lookup failed:", error instanceof Error ? error.name : "UnknownError");
        return { ok: false, reason: "unreachable" };
      }
    }
    if (addresses.length === 0) return { ok: false, reason: "unreachable" };
    // Every answer must be allowed: a mixed answer is how rebinding attacks start.
    const own = new Set([...(options.ownAddresses ?? interfaceAddresses)()].map((address) => unmapped(address).toLowerCase()));
    if (addresses.some((entry) => isDeniedAddress(entry.address, port, options.selfPorts, own))) return { ok: false, reason: "denied" };
    const chosen = addresses[0]!;
    return { ok: true, address: unmapped(chosen.address), family: isIP(unmapped(chosen.address)) === 6 ? 6 : 4 };
  };
}
