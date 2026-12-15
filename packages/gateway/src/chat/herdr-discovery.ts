import { createHash } from "node:crypto";
import { z } from "zod/v4";
import { HerdrDiscoveryQuerySchema, type HerdrSession } from "@matrix-os/contracts/herdr-terminals";
import type { DiscoveredMachine } from "@matrix-os/herdr-core-client/sessions";
import { wrapExternalContent } from "@matrix-os/kernel/security/external-content";
import type { DesktopLinkRegistry } from "../desktop-link/registry.js";
import type { HerdrAdapter } from "../herdr/adapter.js";
import { privatePreviewHerdrOwner } from "../herdr/private-preview.js";
import type { ManagedTerminalBroker } from "./managed-terminal-source.js";

export const HerdrDiscoveryActionSchema = HerdrDiscoveryQuerySchema.extend({ action: z.literal("discover") });
type Query = z.infer<typeof HerdrDiscoveryActionSchema>;
type Machine = Omit<DiscoveredMachine, "online"> & {
  online: boolean | null;
  terminalInventory?: "unknown" | "unavailable";
  inventoryOnly?: true;
  runtimeSlot?: string;
  source?: "matrix" | "herdr";
  core?: "private";
  via?: { id: string; name: string };
};
type Inventory = { machines: Machine[]; partial?: boolean };
type Desktop = ReturnType<DesktopLinkRegistry["linked"]>[number];

// Short answers by default; each follow-up queries current presence.
const PAGE_SIZE = 5;
// The canonical Chat tool output and detached Codex runner retain 4,000 UTF-16
// units, including the MCP envelope. A truncated JSON page is unusable.
const MAX_SAVED_OUTPUT_LENGTH = 4_000;
// The MCP request times out after 15 seconds. Retain time to return healthy
// sources even when a linked core's own call deadline is much longer.
const INVENTORY_SOURCE_DEADLINE_MS = 10_000;
const addressOrder = new Intl.Collator("en", { numeric: true });
function page<T>(rows: T[], offset: number, limit = PAGE_SIZE) {
  const items = rows.slice(offset, offset + limit);
  return { items, total: rows.length, nextOffset: offset + items.length < rows.length ? offset + items.length : null };
}

function fitsSavedOutput(response: unknown): boolean {
  return wrapExternalContent(JSON.stringify(response), { source: "terminal" }).length <= MAX_SAVED_OUTPUT_LENGTH;
}

function boundedPage<T, Response>(rows: T[], offset: number, render: (result: ReturnType<typeof page<T>>) => Response): Response {
  for (let limit = PAGE_SIZE; limit > 1; limit -= 1) {
    const response = render(page(rows, offset, limit));
    if (fitsSavedOutput(response)) return response;
  }
  // One row fits within its individual field limits. Never drop a selectable
  // entry just to make a page shorter.
  return render(page(rows, offset, 1));
}
const empty = (): Inventory => ({ machines: [] });

function discoveryTerminal(machine: string, terminal: Machine["terminals"][number]) {
  return { address: machine + "/" + terminal.id, title: terminal.title,
    ...(terminal.revision ? { revision: terminal.revision } : {}) };
}

function viaDesktop(deviceId: string, machine: string) {
  return "desktop:" + deviceId + "/machine:" + machine;
}

async function managedInventory(broker: ManagedTerminalBroker, input: Query, signal: AbortSignal): Promise<() => Inventory> {
  const list = await broker.computers(signal);
  const name = input.machineQuery?.toLowerCase();
  const peers = list.computers.filter(row => (!name || row.name.toLowerCase().includes(name) || row.runtimeSlot.includes(name))
    && (!input.machine || input.machine === `matrix:${row.machineId}`));
  const loadTerminals = Boolean(input.machine || input.query);
  const inspected = loadTerminals ? peers.slice(0, 4) : [];
  const snapshots = await Promise.allSettled(inspected.map(peer => broker.terminals(peer.machineId, signal)));
  const machines = peers.map((peer, index): Machine => {
    const result = snapshots[index];
    const terminalInventory = result?.status === "fulfilled" && result.value.available ? undefined
      : result ? "unavailable" : "unknown";
    return {
      id: `matrix:${peer.machineId}`, name: peer.name, runtimeSlot: peer.runtimeSlot, source: "matrix", online: true,
      state: "connected", terminalInventory, terminals: result?.status === "fulfilled" ? result.value.sessions : [],
    };
  });
  return () => ({
    machines, partial: list.partial || (loadTerminals && (inspected.length !== peers.length ||
      machines.some(machine => machine.terminalInventory === "unavailable"))),
  });
}

function enrolledInventory(desktop: Desktop, input: Query, ref: { id: string; name: string }, sessions: HerdrSession[]): Machine[] {
  const machineQuery = input.machineQuery?.toLowerCase();
  const groups = new Map<string, Machine>();
  for (const row of sessions) {
    const alias = row.machine;
    if (!alias || !row.revision || (machineQuery && !alias.includes(machineQuery))) continue;
    let machine = groups.get(alias);
    if (!machine) {
      machine = { id: viaDesktop(desktop.deviceId, alias), name: alias, online: true,
        state: "connected", source: "herdr", core: "private", via: ref, terminals: [] };
      groups.set(alias, machine);
    }
    machine.terminals.push({ id: row.id, title: row.title, status: row.status, revision: row.revision });
  }
  return [...groups.values()];
}

async function desktopInventory(registry: DesktopLinkRegistry, desktop: Desktop, input: Query): Promise<() => Inventory> {
  const id = "desktop:" + desktop.deviceId;
  const lease = await registry.chatLease(desktop.deviceId);
  if (!lease) return empty;
  const machine: Machine = { id, name: lease.name, online: true, terminalInventory: "unknown", terminals: [] };
  const listsLocalTerminals = (input.machine === id || (!input.machine && input.query)) &&
    (!input.machineQuery || machine.name.toLowerCase().includes(input.machineQuery.toLowerCase()));
  const listsEnrolledTerminals = !input.machine || input.machine.startsWith(id + "/machine:");
  let enrolled: Machine[] = [];
  if (listsLocalTerminals || listsEnrolledTerminals) {
    try {
      const list = await desktop.adapter.listForLinkedChatControl();
      if (listsLocalTerminals) {
        machine.terminalInventory = list.available ? undefined : "unavailable";
        machine.terminals = list.sessions.filter(row => !row.machine);
      }
      if (listsEnrolledTerminals) enrolled = enrolledInventory(desktop, input, { id, name: lease.name }, list.sessions);
    } catch (error: unknown) {
      console.warn("[chat-herdr] Desktop terminals unavailable", error instanceof Error ? error.name : "unknown_error");
      if (listsLocalTerminals) machine.terminalInventory = "unavailable";
    }
  }
  if ((machine.terminals.length > 0 || enrolled.length > 0) && !await lease.validate()) return empty;
  const enrolledAliases = new Set(enrolled.map(remote => remote.name));
  // Read the snapshot at response time. Replacement, expiry and revocation during
  // another source's lookup must not leak the old connection's inventory.
  return () => {
    if (!lease.current()) return empty();
    const snapshot = lease.herdrMachines();
    const machines: Machine[] = [machine, ...enrolled];
    for (const row of snapshot ?? []) {
      const source = row.source ?? "herdr";
      const slot = row.source === "matrix" ? row.runtimeSlot : undefined;
      const privateCore = row.source !== "matrix" && row.core === "private";
      if (privateCore && enrolledAliases.has(row.name)) continue;
      machines.push({
        ...(privateCore ? { core: "private" as const } : {}),
        id: "via:" + desktop.deviceId + ":" + (privateCore ? "private-herdr" : source) + ":" + row.name + (slot ? ":" + slot : ""), name: row.name,
        ...(slot ? { runtimeSlot: slot } : {}),
        online: row.state === "connected" ? true : null, state: row.state,
        via: { id, name: machine.name }, source, inventoryOnly: true, terminals: [],
      });
    }
    return {
      machines,
      partial: machine.terminalInventory === "unavailable" ||
        (!input.machine || input.machine.startsWith("via:") ? !snapshot || lease.herdrMachinesPartial() === true : false),
    };
  };
}

function withinInventoryDeadline<T>(inventory: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Inventory source timed out")), INVENTORY_SOURCE_DEADLINE_MS);
    timer.unref?.();
  });
  return Promise.race([inventory, deadline]).finally(() => clearTimeout(timer));
}

export async function discoverChatTerminals(
  adapter: Pick<HerdrAdapter, "discoverTerminals"> | null, input: Query, desktops?: DesktopLinkRegistry | null,
  managed?: { broker: ManagedTerminalBroker; signal: AbortSignal },
) {
  const sources: Array<Promise<() => Inventory>> = [];
  const requestedMachine = input.machine?.replace(/^herdr:/, "machine:");
  if (managed && (!requestedMachine || requestedMachine.startsWith("matrix:"))) {
    sources.push(managedInventory(managed.broker, input, managed.signal));
  }
  const needGateway = !requestedMachine || requestedMachine === "gateway" || requestedMachine.startsWith("machine:");
  if (adapter && needGateway) {
    sources.push(adapter.discoverTerminals().then(({ machines }) => () => ({
      machines: machines.map(machine => ({
        ...machine,
        id: machine.id.replace(/^herdr:/, "machine:"),
        ...(machine.state ? {
          online: machine.state === "connected" ? true : null,
          source: "herdr" as const, via: { id: "gateway", name: "Current Matrix computer" },
        } : {}),
      })),
    })));
  }
  if (desktops) {
    for (const device of desktops.linked()) {
      const id = "desktop:" + device.deviceId;
      if (input.machine && input.machine !== id && !input.machine.startsWith(id + "/machine:")
        && !input.machine.startsWith("via:" + device.deviceId + ":")) continue;
      sources.push(desktopInventory(desktops, device, input));
    }
    if (!input.machine || input.machine.startsWith("desktop:")) {
      sources.push(desktops.pairedOffline().then(device => () => device?.current() ? {
        machines: [{ id: "desktop:" + device.deviceId, name: device.name, online: false, terminals: [] }],
      } : empty()));
    }
  }
  const machines: Machine[] = [];
  let partial = false;
  for (const result of await Promise.allSettled(sources.map(withinInventoryDeadline))) {
    if (result.status === "fulfilled") {
      const inventory = result.value();
      machines.push(...inventory.machines);
      partial ||= inventory.partial === true;
    } else {
      console.warn("[chat-herdr] Inventory source unavailable", result.reason instanceof Error ? result.reason.name : "unknown_error");
      partial = true;
    }
  }
  if (needGateway && !machines.some(machine => machine.id === "gateway")) {
    // This owner-scoped request reached the gateway even when its Herdr is down.
    machines.push({ id: "gateway", name: "Current Matrix computer", online: true, terminalInventory: "unavailable", terminals: [] });
    partial = true;
  }
  const completeness = partial ? { partial: true } : {};
  const offset = input.offset ?? 0;
  const nameOf = (machine: Machine) => {
    if (machine.id !== "gateway") return machine.name;
    if (privatePreviewHerdrOwner(process.env)) return `Private Preview ${process.env.MATRIX_HANDLE}`;
    const label = process.env.MATRIX_RUNTIME_SLOT === "primary" ? "Main Computer" : machine.name;
    return process.env.MATRIX_HANDLE ? `${label} (${process.env.MATRIX_HANDLE})` : label;
  };
  const machineQuery = input.machineQuery?.toLowerCase();
  const filtered = machines.filter(machine =>
    (!input.onlineOnly || machine.online === true) &&
    (!machineQuery || nameOf(machine).toLowerCase().includes(machineQuery) || machine.runtimeSlot?.includes(machineQuery)));
  if (!input.machine && !input.query) {
    filtered.sort((a, b) => Number(b.id === "gateway") - Number(a.id === "gateway") ||
      Number(b.online) - Number(a.online) || a.id.localeCompare(b.id));
    const overview = (result: ReturnType<typeof page<Machine>>, inlineTerminals: boolean) => ({
      ...completeness, source: "Current Matrix computer and computers reported by it or its paired desktops",
      total: result.total, nextOffset: result.nextOffset,
      machines: result.items.map(machine => ({
        id: machine.id, name: nameOf(machine), online: machine.online,
        ...(machine.terminalInventory ? { terminalInventory: machine.terminalInventory } : {}),
        ...(machine.via ? { via: machine.via } : {}),
        ...(machine.source ? { source: machine.source, state: machine.state } : {}),
        ...(machine.inventoryOnly ? { inventoryOnly: true } : {}),
        ...(machine.runtimeSlot ? { runtimeSlot: machine.runtimeSlot } : {}),
        ...(machine.core ? { core: machine.core } : {}),
        terminalCount: machine.online && !machine.terminalInventory && !machine.inventoryOnly ? machine.terminals.length : null,
        ...(inlineTerminals && machine.online && machine.terminals.length > 0 && machine.terminals.length <= 3
          ? { terminals: machine.terminals.map(t => discoveryTerminal(machine.id, t)) } : {}),
      })),
    });
    const full = overview(page(filtered, offset), true);
    return fitsSavedOutput(full) ? full : boundedPage(filtered, offset, result => overview(result, false));
  }
  const selected = requestedMachine ? filtered.find(m => m.id === requestedMachine) : undefined;
  if (input.machine && !selected) return { ...completeness, machine: input.machine, status: "not_listed" };
  if (selected?.inventoryOnly) return { machine: selected.id, name: selected.name, status: "inventory_only", state: selected.state, via: selected.via, source: selected.source, core: selected.core, runtimeSlot: selected.runtimeSlot };
  if (selected?.terminalInventory === "unavailable") return { machine: selected.id, status: "terminal_inventory_unavailable" };
  if (selected?.via && selected.online !== true) return { machine: selected.id, status: selected.state, via: selected.via };
  if (selected && !selected.online) return { ...completeness, machine: selected.id, status: "offline" };
  const query = input.query?.toLowerCase() ?? "";
  const matching = (selected ? [selected] : filtered).filter(m => m.online && !m.inventoryOnly).flatMap(m =>
    m.terminals.filter(t => t.title.toLowerCase().includes(query) || (m.id + "/" + t.id).includes(query))
      .map(t => ({ ...discoveryTerminal(m.id, t), status: t.status })),
  );
  matching.sort((a, b) => addressOrder.compare(a.address, b.address));
  const scope = createHash("sha256").update(JSON.stringify([
    selected?.id ?? null, machineQuery ?? "", query, input.onlineOnly === true,
  ])).digest("hex");
  return boundedPage(matching, offset, result => ({
    ...(partial || (!selected && filtered.some(machine => machine.inventoryOnly)) ? { partial: true } : {}),
    ...(selected ? { machine: selected.id, name: nameOf(selected), status: "online" } : {}),
    pagination: { scope, offset },
    total: result.total, nextOffset: result.nextOffset, terminals: result.items,
  }));
}
