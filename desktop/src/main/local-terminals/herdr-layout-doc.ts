// The raw `herdr-app` document of one ssh machine (spec 2720). It is untrusted:
// an unknown shape or a passed limit makes a tab read-only or the document
// unsupported, so nothing partial is ever shown, or edited, as if it were whole.
import { z } from "zod/v4";
import {
  HERDR_DEPTH_MAX, HERDR_DOC_MAX_BYTES, HERDR_NAME_MAX, HERDR_PANES_MAX, HERDR_SPACES_MAX, HERDR_TABS_MAX, HerdrWeightSchema,
  type HerdrNode, type HerdrSpace, type HerdrTab,
} from "../../shared/herdr-layouts";
import { LOCAL_TERMINAL_ID_PATTERN, LOCAL_TERMINAL_LIST_MAX } from "../../shared/local-terminals";

const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const NameSchema = z.string().transform((name) => name.replace(UNSAFE, "").slice(0, HERDR_NAME_MAX));

// Extra fields are Herdr's own and are ignored here, except in a node's size.
const RawDocSchema = z.object({ spaces: z.array(z.unknown()).max(HERDR_SPACES_MAX) });
const RawSpaceSchema = z.object({ id: z.string().regex(/^sp[0-9a-f]{32}$/), name: NameSchema, tabs: z.array(z.unknown()).max(HERDR_TABS_MAX) });
const RawTabSchema = z.object({ id: z.string().regex(/^t[0-9a-f]{32}$/), name: z.unknown().optional(), root: z.unknown().optional() });
// Strict: another key beside the weight changes what Herdr draws, and a resize here writes only the weight.
const RawSizeSchema = z.strictObject({ weight: HerdrWeightSchema }).optional();
const RawNodeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("block"), id: z.string().regex(/^p[0-9a-f]{32}$/), size: RawSizeSchema,
    // Always bare: it names a terminal on the document's own machine.
    content: z.object({ terminal: z.string().regex(LOCAL_TERMINAL_ID_PATTERN) }),
    children: z.undefined().optional(),
  }),
  z.object({
    type: z.enum(["row", "column"]), id: z.string().regex(/^[ts][0-9a-f]{32}$/), size: RawSizeSchema,
    children: z.array(z.unknown()).min(1).max(HERDR_PANES_MAX),
    content: z.undefined().optional(),
  }),
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withinSize(raw: unknown): boolean {
  try {
    const text = JSON.stringify(raw) as string | undefined;
    return text !== undefined && Buffer.byteLength(text, "utf8") <= HERDR_DOC_MAX_BYTES;
  } catch (error: unknown) {
    // Nested too deeply to serialize, so too deep to read.
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/**
 * Everything a tab's tree names, whether or not its shape is known. Walks with
 * its own stack, so depth is measured before anything recurses. `ids` and
 * `terminals` are bounded by the document's size, checked first.
 */
function scanTree(root: unknown) {
  const ids: string[] = [];
  const terminals = new Set<string>();
  let panes = 0;
  let depth = 0;
  let repeated = false;
  const pending = [{ node: root, level: 1 }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node, level } = next;
    depth = Math.max(depth, level);
    if (!isRecord(node)) continue;
    if (typeof node.id === "string") ids.push(node.id);
    if (node.type === "block") panes += 1;
    const terminal = isRecord(node.content) ? node.content.terminal : undefined;
    if (typeof terminal === "string" && LOCAL_TERMINAL_ID_PATTERN.test(terminal)) {
      repeated ||= terminals.has(terminal);
      terminals.add(terminal);
    }
    if (!Array.isArray(node.children)) continue;
    // Last child first, so terminals come out in the order they are shown.
    for (let index = node.children.length - 1; index >= 0; index -= 1) pending.push({ node: node.children[index], level: level + 1 });
  }
  return { ids, terminals: [...terminals], readable: !repeated && panes <= HERDR_PANES_MAX && depth <= HERDR_DEPTH_MAX };
}

/** Null for any unknown shape. Only called once scanTree has bounded the depth. */
function parseNode(machine: string, raw: unknown, rootId: string | null): HerdrNode | null {
  const parsed = RawNodeSchema.safeParse(raw);
  if (!parsed.success) return null;
  const node = parsed.data;
  const weight = node.size?.weight ?? 1;
  if (node.type === "block") {
    return rootId === null ? { type: "pane", id: node.id, terminal: `${machine}/${node.content.terminal}`, weight } : null;
  }
  // A tab's root has the tab's id; every other container has its own `s…`.
  if (rootId === null ? !node.id.startsWith("s") : node.id !== rootId) return null;
  const children: HerdrNode[] = [];
  for (const rawChild of node.children) {
    const child = parseNode(machine, rawChild, null);
    if (!child) return null;
    children.push(child);
  }
  return { type: node.type, id: node.id, weight, children };
}

export function parseHerdrDoc(machine: string, raw: unknown): { state: "ready" | "none" | "unsupported"; spaces: HerdrSpace[] } {
  if (raw === null) return { state: "none", spaces: [] };
  const spaces = withinSize(raw) ? parseSpaces(machine, raw) : null;
  return spaces ? { state: "ready", spaces } : { state: "unsupported", spaces: [] };
}

function parseSpaces(machine: string, raw: unknown): HerdrSpace[] | null {
  const doc = RawDocSchema.safeParse(raw);
  if (!doc.success) return null;
  // Both are bounded by the document's size, checked before.
  const seenIds = new Set<string>();
  const tabsByTerminal = new Map<string, number>();
  /** False when the id was already used: edits find nodes by id, so one must mean one node. */
  const claim = (id: string) => seenIds.size < seenIds.add(id).size;

  const spaces: HerdrSpace[] = [];
  let tabCount = 0;
  for (const rawSpace of doc.data.spaces) {
    const space = RawSpaceSchema.safeParse(rawSpace);
    if (!space.success || !claim(space.data.id)) return null;
    tabCount += space.data.tabs.length;
    if (tabCount > HERDR_TABS_MAX) return null;
    const tabs: HerdrTab[] = [];
    for (const rawTab of space.data.tabs) {
      const tab = RawTabSchema.safeParse(rawTab);
      if (!tab.success) return null;
      const { id } = tab.data;
      const name = NameSchema.safeParse(tab.data.name);
      const tree = scanTree(tab.data.root);
      // The root carries the tab's id, so that pair counts once.
      const rootSharesId = isRecord(tab.data.root) && tab.data.root.id === id;
      if (!claim(id) || !tree.ids.slice(rootSharesId ? 1 : 0).every(claim)) return null;
      // More than a core can list: no bounded list of its terminals would be whole.
      if (tree.terminals.length > LOCAL_TERMINAL_LIST_MAX) return null;
      const terminals = tree.terminals.map((terminal) => `${machine}/${terminal}`);
      for (const terminal of terminals) tabsByTerminal.set(terminal, (tabsByTerminal.get(terminal) ?? 0) + 1);
      const root = name.success && tree.readable ? parseNode(machine, tab.data.root, id) : null;
      tabs.push({ id, name: name.success ? name.data : "", readOnly: root === null, root, terminals });
    }
    spaces.push({ id: space.data.id, name: space.data.name, tabs });
  }

  // A terminal in two tabs: neither tab can say where it belongs.
  const shared = (tab: HerdrTab) => tab.terminals.some((terminal) => tabsByTerminal.get(terminal) !== 1);
  return spaces.map((space) => ({
    ...space, tabs: space.tabs.map((tab) => (shared(tab) ? { ...tab, readOnly: true, root: null } : tab)),
  }));
}
