import { z } from "zod/v4";
import { HerdrDiscoveryQuerySchema } from "@matrix-os/contracts/herdr-terminals";
import type { DiscoveredMachine } from "@matrix-os/herdr-core-client/sessions";
import type { DesktopLinkRegistry } from "../desktop-link/registry.js";
import type { HerdrAdapter } from "../herdr/adapter.js";
import { privatePreviewHerdrOwner } from "../herdr/private-preview.js";

export const HerdrDiscoveryActionSchema = HerdrDiscoveryQuerySchema.extend({ action: z.literal("discover") });

// Short answers by default; each follow-up queries current presence.
const PAGE_SIZE = 5;
// The MCP request times out after 15 seconds. Retain time to return healthy
// sources even when a linked core's own call deadline is much longer.
const INVENTORY_SOURCE_DEADLINE_MS = 10_000;
const addressOrder = new Intl.Collator("en", { numeric: true });
function page<T>(rows: T[], offset: number) {
  const items = rows.slice(offset, offset + PAGE_SIZE);
  return { items, total: rows.length, nextOffset: offset + items.length < rows.length ? offset + items.length : null };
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
  adapter: Pick<HerdrAdapter, "discoverTerminals"> | null,
  input: z.infer<typeof HerdrDiscoveryActionSchema>,
  desktops?: DesktopLinkRegistry | null,
) {
  const inventories: Array<Promise<() => DiscoveredMachine[]>> = [];
  if (adapter && !input.machine?.startsWith("desktop:")) {
    inventories.push(adapter.discoverTerminals().then(({ machines }) => () => machines));
  }
  if (desktops) {
    for (const device of desktops.linked()) {
      const id = "desktop:" + device.deviceId;
      if (input.machine && input.machine !== id) continue;
      inventories.push((async () => {
        const lease = await desktops.chatLease(device.deviceId);
        if (!lease) return () => [];
        const machine: DiscoveredMachine = { id, name: device.name, online: true, terminals: [] };
        // Computer presence does not require attaching to a terminal or opening the core.
        if (input.machine || input.query) {
          const list = await device.adapter.list();
          machine.online = list.available;
          machine.terminals = list.sessions;
        }
        // Other sources can still be loading when this one finishes.
        return () => lease.current() ? [machine] : [];
      })());
    }
  }
  const results = await Promise.allSettled(inventories.map(withinInventoryDeadline));
  const machines: DiscoveredMachine[] = [];
  for (const result of results) {
    if (result.status === "fulfilled") machines.push(...result.value());
    else console.warn("[chat-herdr] Inventory source unavailable", result.reason instanceof Error ? result.reason.name : "unknown_error");
  }
  if (results.length && results.every(result => result.status === "rejected")) throw new Error("Inventory unavailable");
  const completeness = results.some(result => result.status === "rejected") ? { partial: true } : {};
  const offset = input.offset ?? 0;
  const nameOf = (machine: typeof machines[number]) =>
    machine.id === "gateway" && privatePreviewHerdrOwner(process.env)
      ? `Private Preview ${process.env.MATRIX_HANDLE}` : machine.name;

  if (!input.machine && !input.query) {
    const ordered = [...machines].sort((a, b) =>
      Number(b.id === "gateway") - Number(a.id === "gateway") ||
      Number(b.online) - Number(a.online) || a.id.localeCompare(b.id),
    );
    const result = page(ordered, offset);
    return {
      ...completeness,
      source: "Current computer, its Herdr remotes and its paired desktops",
      total: result.total, nextOffset: result.nextOffset,
      machines: result.items.map(machine => ({
        id: machine.id, name: nameOf(machine), online: machine.online,
        terminalCount: machine.online && !machine.id.startsWith("desktop:") ? machine.terminals.length : null,
        ...(machine.online && machine.terminals.length > 0 && machine.terminals.length <= 3
          ? { terminals: machine.terminals.map(t => ({ address: machine.id + "/" + t.id, title: t.title })) } : {}),
      })),
    };
  }
  const selected = input.machine ? machines.find(m => m.id === input.machine) : undefined;
  if (input.machine && !selected) return { ...completeness, machine: input.machine, status: "not_listed" };
  if (selected && !selected.online) return { ...completeness, machine: selected.id, status: "offline" };
  const query = input.query?.toLowerCase() ?? "";
  const matching = (selected ? [selected] : machines).filter(m => m.online).flatMap(m =>
    m.terminals.filter(t => t.title.toLowerCase().includes(query) || (m.id + "/" + t.id).includes(query))
      .map(t => ({ address: m.id + "/" + t.id, title: t.title, status: t.status })),
  );
  matching.sort((a, b) => addressOrder.compare(a.address, b.address));
  const result = page(matching, offset);
  return {
    ...completeness,
    ...(selected ? { machine: selected.id, name: nameOf(selected), status: "online" } : {}),
    total: result.total, nextOffset: result.nextOffset, terminals: result.items,
  };
}
