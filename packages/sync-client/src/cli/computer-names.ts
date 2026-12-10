import { createMatrixClient, MatrixClientError, type Computer, type MatrixClient } from "@matrix-os/client";
import {
  computerDisplayName, DEFAULT_COMPUTER_NAME_THEME, studioComputerIdForSlot,
  type ComputerIdentityNamedRecord, type ComputerNameTheme,
} from "@matrix-os/contracts/studio";
import type { AuthData } from "../auth/token-store.js";
import type { ResolvedCliProfile } from "./profiles.js";

const NAME_LOOKUP_TIMEOUT_MS = 2_500;

export async function listCliComputers(client: MatrixClient, signal?: AbortSignal): Promise<Computer[]> {
  const items: Computer[] = [];
  let after: string | undefined;
  // Eight pages of 50 are above the platform's cap on an owner's inventory.
  for (let page = 0; page < 8; page++) {
    const result = await client.computers.list(after ? { after } : {}, { signal });
    items.push(...result.items);
    if (!result.nextCursor) break;
    after = result.nextCursor;
  }
  return items;
}

interface ComputerNaming {
  identities: ComputerIdentityNamedRecord[];
  theme: ComputerNameTheme;
}

async function optionalRead<T>(request: Promise<T>): Promise<T | null> {
  try {
    return await request;
  } catch (error: unknown) {
    // Older platforms and restricted sessions can still serve the inventory.
    if (error instanceof MatrixClientError) return null;
    throw error;
  }
}

export async function readCliComputerNames(
  client: MatrixClient,
  signal: AbortSignal = AbortSignal.timeout(NAME_LOOKUP_TIMEOUT_MS),
): Promise<ComputerNaming | null> {
  const identity = client.computers.identity;
  const [names, namingTheme] = await Promise.all([
    optionalRead(identity.named.list({}, { signal })),
    optionalRead(identity.theme.get({}, { signal })),
  ]);
  if (!names) return null;
  return { identities: names.items, theme: namingTheme?.theme ?? DEFAULT_COMPUTER_NAME_THEME };
}

export function applyCliComputerNames(
  items: Computer[],
  naming: ComputerNaming | null,
): Computer[] {
  if (!naming) return items;
  const names = new Map(naming.identities.flatMap(({ computerId, name }) => name ? [[computerId, name] as const] : []));
  const taken = [...names.values()];
  return items.map((item) => {
    const key = studioComputerIdForSlot(item.runtimeSlot);
    const name = names.get(key);
    // The inventory has runtime slots rather than database machine IDs.
    const label = computerDisplayName({ name, deviceName: item.label, machineId: key, theme: naming.theme, taken });
    if (!name) taken.push(label);
    return { ...item, label };
  });
}

// Interpret only gateway bases the session router can unambiguously associate
// with an inventory row. Configured direct gateways may be entirely different computers.
function selectShellComputer(items: Computer[], gateway: URL, auth: AuthData): Computer | undefined {
  const path = gateway.pathname.replace(/\/+$/, "");
  if (!path) {
    return items.find((item) => item.handle === auth.handle && item.runtimeSlot === (auth.runtimeSlot ?? "primary"));
  }
  const route = /^\/vm\/([^/]+)(?:\/~runtime\/([^/]+))?$/.exec(path);
  if (!route) return undefined;
  const [, handle, slot] = route;
  if (slot) return items.find((item) => item.handle === handle && item.runtimeSlot === slot);
  const matches = items.filter((item) => item.handle === handle);
  return matches.find((item) => item.runtimeSlot === "primary") ?? (matches.length === 1 ? matches[0] : undefined);
}

export async function readShellComputer(
  profile: ResolvedCliProfile,
  auth: AuthData | null,
): Promise<{ runtimeSlot: string; name: string } | undefined> {
  if (!auth || !URL.canParse(profile.gatewayUrl)) return undefined;
  const gateway = new URL(profile.gatewayUrl);
  if (gateway.origin !== new URL(profile.platformUrl).origin || gateway.search || gateway.hash) return undefined;
  const client = createMatrixClient({ platformUrl: profile.platformUrl, auth: { kind: "bearer", token: auth.accessToken } });
  const signal = AbortSignal.timeout(NAME_LOOKUP_TIMEOUT_MS);
  try {
    const [items, names] = await Promise.all([listCliComputers(client, signal), readCliComputerNames(client, signal)]);
    const target = selectShellComputer(applyCliComputerNames(items, names), gateway, auth);
    return target && { runtimeSlot: target.runtimeSlot, name: target.label };
  } catch (error: unknown) {
    if (error instanceof MatrixClientError) return undefined;
    throw error;
  } finally {
    client.dispose();
  }
}

export async function nameCliComputer(client: MatrixClient, slot: string): Promise<Computer> {
  const [computer, names] = await Promise.all([client.computers.get(slot), readCliComputerNames(client)]);
  if (!names) return computer;
  const key = studioComputerIdForSlot(computer.runtimeSlot);
  if (!names.identities.some((entry) => entry.computerId === key && entry.name)) {
    // Use the list's ordering for defaults, which can depend on names already in use.
    try {
      const inventory = await listCliComputers(client, AbortSignal.timeout(NAME_LOOKUP_TIMEOUT_MS));
      const match = applyCliComputerNames(inventory, names).find((item) =>
        item.runtimeSlot === computer.runtimeSlot && item.handle === computer.handle);
      if (match) return { ...computer, label: match.label };
    } catch (error: unknown) {
      if (!(error instanceof MatrixClientError)) throw error;
      return computer;
    }
  }
  return applyCliComputerNames([computer], names)[0]!;
}
