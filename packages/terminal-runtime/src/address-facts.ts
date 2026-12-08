import { lstat, readFile } from "node:fs/promises";
import { TerminalSpaceSlugSchema } from "@matrix-os/contracts/terminal-search";
import { z } from "zod/v4";

/**
 * Terminal address facts (spec 2772 S1): each tab's `<n>`, each workspace's
 * next `<n>` and its `<space>`, and the spaces of deleted workspaces. Like the
 * launch facts, they live beside the workspace state, never in it: the state
 * file's strict schema is read by the previous runtime after a host-bundle
 * rollback, which would reject any key it does not know. A missing or
 * unreadable facts file means older state: tabs are numbered again.
 */
export const MAX_RETIRED_ADDRESS_SPACES = 1_000;
const MAX_FACTS_BYTES = 4 * 1024 * 1024;

const AddressNumberSchema = z.number().int().min(1).max(99_999);
const WorkspaceFactsSchema = z.object({
  space: TerminalSpaceSlugSchema.optional(),
  next: z.number().int().min(1).max(100_000).optional(),
  tabs: z.record(z.string().max(256), AddressNumberSchema),
});
const FileSchema = z.object({
  version: z.literal(1),
  workspaces: z.record(z.string().max(256), z.unknown()),
  retiredSpaces: z.array(TerminalSpaceSlugSchema).max(MAX_RETIRED_ADDRESS_SPACES).optional(),
});

export type WorkspaceAddressFacts = z.infer<typeof WorkspaceFactsSchema>;
export interface AddressFacts {
  workspaces: Map<string, WorkspaceAddressFacts>;
  retiredSpaces: string[];
}

/** The fields the store keeps in memory and moves to the facts file on write. */
interface AddressedState {
  retiredAddressSpaces?: string[];
  workspaces: Record<string, {
    addressSpace?: string;
    nextAddressNumber?: number;
    tabs: Record<string, { addressNumber?: number }>;
  }>;
}

export function emptyAddressFacts(): AddressFacts {
  return { workspaces: new Map(), retiredSpaces: [] };
}

export async function readAddressFacts(path: string): Promise<AddressFacts> {
  const facts = emptyAddressFacts();
  let raw: string;
  try {
    const entry = await lstat(path);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.size > MAX_FACTS_BYTES) {
      console.warn("[terminal-runtime] address facts file ignored");
      return facts;
    }
    raw = await readFile(path, "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") {
      console.warn("[terminal-runtime] address facts unreadable:", error instanceof Error ? error.name : "unknown_error");
    }
    return facts;
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch (error: unknown) {
    if (!(error instanceof SyntaxError)) throw error;
    console.warn("[terminal-runtime] address facts file is not JSON; numbering tabs again");
    return facts;
  }
  const file = FileSchema.safeParse(parsed);
  if (!file.success) return facts;
  facts.retiredSpaces = file.data.retiredSpaces ?? [];
  for (const [workspaceId, value] of Object.entries(file.data.workspaces)) {
    const entry = WorkspaceFactsSchema.safeParse(value);
    if (entry.success) facts.workspaces.set(workspaceId, entry.data);
  }
  return facts;
}

/**
 * Fills each workspace and tab from the facts file; values already in the
 * state (an earlier build wrote them there) win. A workspace the facts know but
 * the state no longer lists (deleted, possibly by a rolled-back runtime) has
 * its space retired, so its addresses never name another project.
 */
export function applyAddressFacts(
  state: AddressedState, facts: AddressFacts, hidden: AddressedState["workspaces"] = {},
): void {
  const retired = new Set([...(state.retiredAddressSpaces ?? []), ...facts.retiredSpaces]);
  for (const [workspaceId, saved] of facts.workspaces) {
    const workspace = state.workspaces[workspaceId] ?? hidden[workspaceId];
    if (!workspace) {
      if (saved.space) retired.add(saved.space);
      continue;
    }
    if (workspace.addressSpace === undefined && saved.space !== undefined) workspace.addressSpace = saved.space;
    if (workspace.nextAddressNumber === undefined && saved.next !== undefined) workspace.nextAddressNumber = saved.next;
    for (const [tabId, number] of Object.entries(saved.tabs)) {
      const tab = workspace.tabs[tabId];
      if (tab && tab.addressNumber === undefined) tab.addressNumber = number;
    }
  }
  if (retired.size > 0) state.retiredAddressSpaces = boundRetired([...retired]);
}

/** Retires a deleted workspace's space; the oldest retired spaces fall off past the bound. */
export function retireAddressSpace(state: AddressedState, space: string | undefined): void {
  if (space === undefined) return;
  state.retiredAddressSpaces = boundRetired([...(state.retiredAddressSpaces ?? []).filter((entry) => entry !== space), space]);
}

/** Removes the address fields from the state (in place) and returns the facts file content. */
export function extractAddressFacts(state: AddressedState, hidden: AddressedState["workspaces"] = {}): string {
  const workspaces: Record<string, WorkspaceAddressFacts> = {};
  for (const [workspaceId, workspace] of Object.entries({ ...hidden, ...state.workspaces })) {
    const tabs: Record<string, number> = {};
    for (const [tabId, tab] of Object.entries(workspace.tabs)) {
      if (tab.addressNumber !== undefined) tabs[tabId] = tab.addressNumber;
      delete tab.addressNumber;
    }
    const entry: WorkspaceAddressFacts = { tabs };
    if (workspace.addressSpace !== undefined) entry.space = workspace.addressSpace;
    if (workspace.nextAddressNumber !== undefined) entry.next = workspace.nextAddressNumber;
    delete workspace.addressSpace;
    delete workspace.nextAddressNumber;
    if (entry.space !== undefined || entry.next !== undefined || Object.keys(tabs).length > 0) workspaces[workspaceId] = entry;
  }
  const retiredSpaces = boundRetired(state.retiredAddressSpaces ?? []);
  delete state.retiredAddressSpaces;
  return `${JSON.stringify({ version: 1, workspaces, ...(retiredSpaces.length > 0 ? { retiredSpaces } : {}) })}\n`;
}

function boundRetired(spaces: string[]): string[] {
  return spaces.slice(-MAX_RETIRED_ADDRESS_SPACES);
}
