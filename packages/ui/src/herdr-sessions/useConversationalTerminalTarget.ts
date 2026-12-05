import { useEffect, useMemo, useState } from "react";
import type { CanonicalChatResourceReference } from "@matrix-os/contracts";
import { desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import { HERDR_TERMINAL_WORKSPACE_ID, HerdrSessionListSchema, type HerdrSession } from "@matrix-os/contracts/herdr-terminals";
import { ManagedTerminalPickerListSchema } from "@matrix-os/contracts/managed-terminal-control";
import { loadDesktopMachines, loadDesktopTerminals } from "../desktop-link/desktop-link-client.js";
import { loadHerdrSessions, type HerdrSessionsRequest } from "./herdr-sessions-client.js";
import { terminalSelectionReply, type TerminalDiscoveryPage } from "./terminal-discovery-choices.js";
import { loadTerminalInventory } from "./useManagedTerminalInventory.js";

type BoundTerminal = { target: CanonicalChatResourceReference; address: string };
const MANAGED_PATH = "/api/terminal/herdr/managed";

async function lookupTerminal(request: HerdrSessionsRequest, address: string, title: string | undefined, revision: string | undefined, signal: AbortSignal): Promise<BoundTerminal | null> {
  const [authority = "", machineOrTerminal, enrolledTerminal] = address.split("/");
  const id = enrolledTerminal ?? machineOrTerminal;
  const scopedRequest: HerdrSessionsRequest = (path, init) => request(path, { ...init, signal: AbortSignal.any([signal, init.signal]) });
  let sessions: HerdrSession[];
  let workspaceId = HERDR_TERMINAL_WORKSPACE_ID;
  let machine: string | undefined;
  if (authority.startsWith("matrix:")) {
    const managedId = authority.slice("matrix:".length);
    const catalog = await loadTerminalInventory(scopedRequest, MANAGED_PATH, ManagedTerminalPickerListSchema, signal);
    if (catalog.kind !== "ready") return null;
    const destinations = catalog.data.computers.filter(row => row.machineId === managedId);
    const destination = destinations[0];
    if (destinations.length !== 1 || !destination) return null;
    const inventory = await loadTerminalInventory(scopedRequest, MANAGED_PATH + "?machine=" + encodeURIComponent(managedId), HerdrSessionListSchema, signal);
    if (inventory.kind !== "ready" || !inventory.data.available) return null;
    workspaceId = destination.workspaceId;
    sessions = inventory.data.sessions;
  } else if (authority.startsWith("desktop:")) {
    const device = authority.slice("desktop:".length);
    const catalog = await loadDesktopMachines(scopedRequest, { reportFailure: true });
    const desktops = catalog.machines.filter(row => row.deviceId === device);
    if (desktops.length !== 1 || desktops[0]?.state !== "online") return null;
    const inventory = await loadDesktopTerminals(scopedRequest, device, "chat-control");
    workspaceId = desktopLinkWorkspaceId(device);
    sessions = inventory.sessions;
    machine = enrolledTerminal ? machineOrTerminal?.slice("machine:".length) : undefined;
  } else {
    const inventory = await loadHerdrSessions((path, init) => scopedRequest(path + "?view=chat-control", init));
    if (!inventory.available) return null;
    sessions = inventory.sessions;
    machine = authority.startsWith("machine:") ? authority.slice("machine:".length) : undefined;
  }
  const matches = sessions.filter(row => row.id === id && row.machine === machine && row.revision);
  const row = matches[0];
  if (matches.length !== 1 || !row?.revision || (title !== undefined && row.title !== title)
    || (revision !== undefined && row.revision !== revision)) return null;
  return { address, target: { kind: "terminal_session", id: workspaceId + ":" + row.tabId, label: row.title, revision: row.revision } };
}

export function useConversationalTerminalTarget({ request, scope, text, page, surface }: {
  request?: HerdrSessionsRequest | null;
  scope?: string | null;
  text: string;
  page?: TerminalDiscoveryPage;
  surface: "desktop" | "web";
}) {
  const capture = () => ({ text, request, scope, pageId: page?.id, reply: terminalSelectionReply(text, page, surface) });
  const [atEdit, setAtEdit] = useState(capture);
  const edit = atEdit.text === text ? atEdit : capture();
  if (edit !== atEdit) setAtEdit(edit);
  const { reply } = edit;
  const address = reply?.address;
  const title = reply?.choice?.title;
  const revision = reply?.choice?.revision;
  const pageId = page?.id;
  const lookup = useMemo(() => request && scope && address ? { request, scope, address, title, revision, pageId } : null,
    [request, scope, address, title, revision, pageId]);
  const [dismissed, setDismissed] = useState<typeof lookup>(null);
  const [resolved, setResolved] = useState<{ lookup: NonNullable<typeof lookup>; bound: BoundTerminal | null } | null>(null);
  const [staged, setStaged] = useState<{ request: HerdrSessionsRequest; scope: string; pageId?: string; bound: BoundTerminal } | null>(null);
  const changed = edit.request !== request || edit.scope !== scope || edit.pageId !== pageId;
  const active = lookup && lookup !== dismissed && !changed ? lookup : null;
  const current = resolved?.lookup === active ? resolved : null;
  const pinned = staged && staged.request === request && staged.scope === scope && staged.pageId === pageId ? staged.bound : undefined;
  if (staged && !pinned) setStaged(null);
  const bound = active ? current?.bound ?? undefined : reply ? undefined : pinned;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void lookupTerminal(active.request, active.address, active.title, active.revision, controller.signal).then(result => {
        if (!controller.signal.aborted) setResolved({ lookup: active, bound: result });
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("[terminal-control] Could not verify exact terminal", error instanceof Error ? error.name : "UnknownError");
          setResolved({ lookup: active, bound: null });
        }
      });
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active]);

  const stage = active && bound && reply?.selectionOnly ? () => {
    setStaged({ request: active.request, scope: active.scope, pageId: active.pageId, bound });
  } : undefined;
  const unresolved = Boolean(request && scope && reply && !reply.choice);
  const pending = unresolved || Boolean(lookup && lookup !== dismissed && !bound);
  return {
    bound, stage,
    pending,
    status: pending ? (unresolved || changed || current
      ? "Terminal selection could not be verified. Ask Chat to list terminals again."
      : "Checking the terminal…") : undefined,
    remove: () => { setDismissed(lookup); setStaged(null); },
  };
}
