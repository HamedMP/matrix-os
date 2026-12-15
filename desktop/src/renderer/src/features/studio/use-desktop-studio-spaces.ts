import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod/v4";
import {
  StudioComputerIdSchema, StudioSpaceItemSchema, StudioSpaceListResultSchema, StudioSpaceMembersResultSchema, StudioSpaceSchema, studioSpaceItemKey,
  type StudioSpace, type StudioSpaceItem, type StudioSpaceMembership,
} from "@matrix-os/contracts/studio";
import {
  createStudioSpacesController, openStudioSpacePage, projectStudioOwnerSpaces, useStudioSpaces,
  type SidebarRow, type StudioSidebarOwnerSpacesProps, type StudioSpacesPort,
} from "@matrix-os/ui/studio";
import { useConnection } from "../../stores/connection";
import type { ShellSessionSummary } from "../../stores/shell-sessions";
import { openExactStudioTerminal } from "./desktop-exact-terminal";
import { captureStudioRuntime } from "./studio-terminal-launch";

type OwnerSpacePort = StudioSpacesPort<StudioSpace, StudioSpaceItem, StudioSpaceMembership>;
type SpaceEntry = { row: Extract<SidebarRow, { type: "session" }>; item: Extract<StudioSpaceItem, { kind: "terminal" }> };

function bindOwnerSpaces(computerId: string) {
  const binding = captureStudioRuntime(computerId);
  if (!binding) return null;
  const { client, current } = binding;

  async function request<T>(operation: "list" | "members" | "update", input: unknown, signal: AbortSignal, schema: z.ZodType<T>): Promise<T> {
    signal.throwIfAborted();
    if (!current()) throw new DOMException("Space owner session changed", "AbortError");
    const raw = await client.post<unknown>(`/api/v1/studio.spaces.${operation}`, input, { signal, maxBytes: 4 * 1024 * 1024 });
    signal.throwIfAborted();
    if (!current()) throw new DOMException("Space owner session changed", "AbortError");
    return z.strictObject({ ok: z.literal(true), result: schema }).parse(raw).result;
  }

  const port: OwnerSpacePort = {
    list: (input, { signal }) => request("list", input, signal, StudioSpaceListResultSchema),
    members: (input, { signal }) => request("members", input, signal, StudioSpaceMembersResultSchema),
    update: (input, { signal }) => request("update", input, signal, StudioSpaceSchema),
  };
  return { port, current };
}

export function useDesktopStudioSpaces({ authority, computerId, catalogAuthority, sessions, rows }: {
  authority: string | null;
  computerId: string;
  catalogAuthority: string | undefined;
  sessions: readonly ShellSessionSummary[];
  rows: readonly SidebarRow[];
}) {
  const api = useConnection((state) => state.api);
  const [controller] = useState(createStudioSpacesController<StudioSpace, StudioSpaceItem, StudioSpaceMembership>);
  const binding = useMemo(() => api && authority ? bindOwnerSpaces(computerId) : null, [api, authority, computerId]);
  const snapshot = useStudioSpaces(controller, authority, binding?.port ?? null);
  const [selection, setSelection] = useState<{ port: OwnerSpacePort; id: string } | null>(null);
  const [memberRead, setMemberRead] = useState<{
    port: OwnerSpacePort; key: string; memberships: readonly StudioSpaceMembership[] | null;
  } | null>(null);
  const ready = snapshot.status === "ready";
  const hasSpaces = ready && snapshot.spaces.length > 0;

  const entries = useMemo<SpaceEntry[] | null>(() => {
    if (!authority || catalogAuthority !== authority) return null;
    const live = new Map(sessions.filter((session) => session.status === "active" && session.incarnation).map((session) => [session.name, session]));
    const runtimeSlot = computerId.slice("computer:".length);
    return rows.flatMap((row) => {
      if (row.type !== "session" || row.computerId !== computerId) return [];
      const session = live.get(row.session.id);
      if (!session) return [];
      const item = StudioSpaceItemSchema.safeParse({ kind: "terminal", computer: { kind: "runtime", runtimeSlot },
        workspaceId: session.workspaceId, tabId: session.tabId, incarnation: session.incarnation });
      return item.success && item.data.kind === "terminal" ? [{ row, item: item.data }] : [];
    });
  }, [authority, catalogAuthority, computerId, rows, sessions]);

  const entriesKey = useMemo(() => entries
    ? JSON.stringify(entries.map(({ item }) => studioSpaceItemKey(item)).sort()) : null, [entries]);
  useEffect(() => {
    if (!binding || !hasSpaces || !entries?.length || entriesKey === null) return;
    const read = new AbortController();
    void controller.members(entries.map(({ item }) => item), read.signal).then((memberships) => {
      if (!read.signal.aborted && binding.current()) setMemberRead({ port: binding.port, key: entriesKey, memberships });
    }).catch((error: unknown) => {
      if (read.signal.aborted || !binding.current()) return;
      console.warn("[studio-spaces] Membership unavailable", error instanceof Error ? error.name : "UnknownError");
      setMemberRead((last) => last?.port === binding.port && last.key === entriesKey && last.memberships
        ? last : { port: binding.port, key: entriesKey, memberships: null });
    });
    return () => read.abort();
  }, [binding, controller, entries, entriesKey, hasSpaces]);

  const exactRead = binding && memberRead?.port === binding.port && memberRead.key === entriesKey ? memberRead : null;
  const membersStatus: StudioSidebarOwnerSpacesProps["spaces"][number]["membersStatus"] = exactRead ? (exactRead.memberships ? "ready" : "unavailable") :
    entries?.length === 0 ? "ready" : "pending";
  const spaces = useMemo(() => projectStudioOwnerSpaces({ spaces: snapshot.spaces, items: entries ?? [],
    memberships: exactRead?.memberships ?? [], itemKey: studioSpaceItemKey })
    .map((space) => ({ ...space, membersStatus })), [entries, exactRead, membersStatus, snapshot.spaces]);

  function openMember(row: SidebarRow, spaceId: string) {
    if (!ready || !authority || !binding?.current() || !exactRead?.memberships || row.type !== "session") return;
    const computer = StudioComputerIdSchema.safeParse(computerId);
    if (!computer.success || row.computerId !== computer.data) return;
    const space = spaces.find(({ id }) => id === spaceId);
    const entry = entries?.find(({ row: member }) => member === row);
    if (!space?.rows.includes(row) || !entry) return;
    const { workspaceId, tabId, incarnation } = entry.item;
    openExactStudioTerminal({ title: row.session.title, computerId: computer.data, ref: { workspaceId, tabId },
      birth: { authority, incarnation } });
  }

  function onOpenSpace(id: string) {
    const space = spaces.find((entry) => entry.id === id);
    if (ready && binding?.current() && space) openStudioSpacePage({ spaceId: id, title: space.label });
  }

  function onPinSpace(id: string, pinned: boolean) {
    if (!ready || !binding?.current()) return;
    void controller.setPinned(id, pinned).catch((error: unknown) => {
      if (!binding.current()) return;
      console.warn("[studio-spaces] Pin unavailable", error instanceof Error ? error.name : "UnknownError");
      toast.error("Couldn't update the Space pin.");
    });
  }

  const selectedId = binding && selection?.port === binding.port ? selection.id : null;
  return {
    openSidebarMember(row: SidebarRow) {
      if (!selectedId || !spaces.some(({ id }) => id === selectedId)) return false;
      openMember(row, selectedId);
      return true;
    },
    sidebar: binding && hasSpaces ? {
      spaces,
      selectedId,
      onSelectSpace(id: string | null) {
        if (binding.current()) setSelection(id ? { port: binding.port, id } : null);
      },
      onOpenSpace, onPinSpace,
    } : undefined,
    page: { spaces, status: snapshot.status, onOpen: openMember },
  };
}
