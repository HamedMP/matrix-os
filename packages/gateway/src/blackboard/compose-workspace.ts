/**
 * The gateway side of the eight blackboard tools for one compose turn: the
 * `BlackboardToolDeps` the kernel tools are registered with. Reads may see
 * any of the owner's views; writes reach only the turn's own draft. Patches
 * stream to the owner's shells as `compose.op` and are never saved here.
 */
import type { BlackboardAskResult, BlackboardToolDeps, BlackboardToolResult } from "@matrix-os/kernel";
import { OWNER_BLOCK_TYPE, type BlackboardView, type JsonPatchOp, type OwnerBlockInfo, type Space } from "@matrix-os/contracts/blackboard";
import { outline, subtrees } from "./compose-drafts.js";
import type { ComposeTurn } from "./compose-turns.js";
import type { OwnerBlocks } from "./owner-blocks.js";
import { BlackboardNotFoundError } from "./repository.js";
import type { BlockSummary } from "./service.js";
import { checkSpaceTheme } from "./space-theme.js";
import type { BlockCatalog, ViewIssue } from "./validate.js";

export type ComposeFrame =
  | { type: "compose.status"; turnId: string; step: "plan" | "data" | "layout" | "check" | "waiting"; text: string }
  | { type: "compose.op"; turnId: string; viewId: string; ops: JsonPatchOp[] }
  | { type: "compose.ask"; turnId: string; questionId: string; text: string; options: string[] }
  | { type: "compose.done"; turnId: string; viewId: string; revision: number | null; summary: string }
  | { type: "compose.failed"; turnId: string; code: string; message: string };

/** What the compose service lends one turn's tools. */
export interface TurnHost {
  isLive(ownerId: string, turnId: string): boolean;
  frame(turn: ComposeTurn, frame: ComposeFrame): void;
  ask(turn: ComposeTurn, question: string, options: string[]): Promise<BlackboardAskResult>;
  commit(turn: ComposeTurn, summary: string): Promise<BlackboardToolResult>;
  sources(turn: ComposeTurn): Promise<unknown>;
  view(ownerId: string, viewId: string): Promise<{ view: BlackboardView; revision: number }>;
  space(ownerId: string): Promise<{ space: Space; revision: number }>;
  check(turn: ComposeTurn, view: BlackboardView): ViewIssue[];
  catalog: BlockCatalog;
  blocks(): BlockSummary[];
  /** Owner-made blocks (rung 3). Without it `blocks_create` answers `blocks_unavailable`. */
  ownerBlocks?: Pick<OwnerBlocks, "list" | "create"> | null;
}

/** A failed build may be retried once with its build error, then the turn stops making blocks. */
const MAX_BUILD_ATTEMPTS = 2;

function compactBlock(block: BlockSummary) {
  return {
    type: block.type, summary: block.summary, binds: Object.keys(block.binds), use: block.use.slice(0, 2), avoid: block.avoid.slice(0, 2),
    minSpan: block.size.minSpan, ...(block.children ? { children: block.children } : {}),
  };
}

function propKeys(schema: unknown): string[] {
  const shape = (schema as { shape?: Record<string, unknown> } | null)?.shape;
  return shape ? Object.keys(shape) : [];
}

const OUTSIDE = { ok: false, issues: [{ rule: "scope", message: "This turn changes only its own draft view" }] };

function compactOwnerBlock(block: OwnerBlockInfo) {
  const { manifest } = block;
  return {
    type: block.type, summary: manifest.summary, binds: Object.keys(manifest.binds), use: manifest.use.slice(0, 2), avoid: manifest.avoid.slice(0, 2), minSpan: manifest.size.minSpan, owner: true,
    ...(manifest.forkedFrom ? { forkOf: manifest.forkedFrom.type } : {}),
  };
}

/** Owner-made block types a patch adds, wherever they sit in its values. */
function ownerTypesIn(value: unknown, found = new Set<string>(), depth = 0): Set<string> {
  if (depth > 40 || !value || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const item of value) ownerTypesIn(item, found, depth + 1);
    return found;
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === "type" && typeof item === "string" && OWNER_BLOCK_TYPE.test(item)) found.add(item);
    else ownerTypesIn(item, found, depth + 1);
  }
  return found;
}

export function createTurnTools(host: TurnHost, turn: ComposeTurn): BlackboardToolDeps {
  let patched = false;
  let builds = 0;
  let owned: Promise<OwnerBlockInfo[]> | null = null;
  const ownerBlocks = () => {
    owned ??= host.ownerBlocks ? host.ownerBlocks.list(turn.ownerId) : Promise.resolve([]);
    return owned;
  };
  return {
    turnId: turn.id,
    ownerId: turn.ownerId,
    turns: { isLive: (ownerId, turnId) => host.isLive(ownerId, turnId) },
    views: {
      async catalog(types) {
        const mine = await ownerBlocks();
        // Prop names ride along so a turn sets only props a block has.
        const builtIn = host.blocks().map((block) => ({ ...compactBlock(block), props: propKeys(host.catalog.manifest(block.type)?.props) }));
        const blocks = [...builtIn, ...mine.map(compactOwnerBlock)];
        if (!types?.length) return { blocks };
        const detail = types.flatMap((type): Array<Record<string, unknown>> => {
          const own = mine.find((block) => block.type === type);
          if (own) return [{ type, props: own.manifest.props ?? {}, binds: own.manifest.binds, events: Object.keys(own.manifest.events) }];
          const manifest = host.catalog.manifest(type);
          return manifest ? [{ type, props: propKeys(manifest.props), binds: manifest.binds, examples: manifest.examples.slice(0, 2) }] : [];
        });
        return { blocks, detail };
      },
      async get(viewId, nodeIds) {
        let view: BlackboardView;
        let draft = false;
        if (viewId === turn.viewId) {
          view = turn.draft.doc;
          draft = true;
        } else {
          try {
            ({ view } = await host.view(turn.ownerId, viewId));
          } catch (error) {
            if (error instanceof BlackboardNotFoundError) return { found: false };
            throw error;
          }
        }
        if (!nodeIds?.length) return { draft, view };
        const { root: _root, ...rest } = view;
        return { draft, view: rest, nodes: subtrees(view, nodeIds), outline: outline(view) };
      },
      async sources() {
        host.frame(turn, { type: "compose.status", turnId: turn.id, step: "data", text: "Reading your data" });
        return host.sources(turn);
      },
    },
    drafts: {
      async patch(viewId, ops) {
        if (viewId !== turn.viewId) return OUTSIDE;
        const added = ownerTypesIn(ops);
        if (added.size > 0) {
          const known = new Set((await ownerBlocks()).map((block) => block.type));
          const unknown = [...added].filter((type) => !known.has(type));
          if (unknown.length > 0) return { ok: false, issues: unknown.map((type) => ({ rule: "unknown-type", message: `${type} is not built yet. Make it with blocks_create first.` })) };
        }
        const applied = turn.draft.apply(ops, (view) => host.check(turn, view));
        if (!applied.ok) return { ok: false, issues: applied.issues };
        if (!patched) {
          patched = true;
          host.frame(turn, { type: "compose.status", turnId: turn.id, step: "layout", text: "Laying out the view" });
        }
        host.frame(turn, { type: "compose.op", turnId: turn.id, viewId, ops });
        return { ok: true, toFix: applied.issues };
      },
      async commit(viewId, summary) {
        if (viewId !== undefined && viewId !== turn.viewId) return OUTSIDE;
        host.frame(turn, { type: "compose.status", turnId: turn.id, step: "check", text: "Checking the view" });
        return host.commit(turn, summary);
      },
      async patchSpace(patch) {
        const current = await host.space(turn.ownerId);
        const readable = patch.theme ? checkSpaceTheme(patch.theme, { before: current.space.theme, turn: { id: turn.id, text: turn.text } }) : null;
        if (readable && !readable.ok) return { ok: false, issues: readable.issues };
        const staged = turn.draft.stageSpace(patch, current);
        if (!staged.ok) return { ok: false, issues: staged.issues };
        return { ok: true, saved: "with the next views_commit", ...(readable?.warning ? { warning: readable.warning } : {}) };
      },
    },
    ask: { ask: (question, options) => host.ask(turn, question, options) },
    blocks: {
      async create(input) {
        if (!host.ownerBlocks) return { ok: false, code: "blocks_unavailable", message: "Owner-made blocks are not available here. Use built-in blocks." };
        if (builds >= MAX_BUILD_ATTEMPTS) return { ok: false, code: "stop", message: "No more block builds in this turn. Build the closest view from existing blocks and say what is missing." };
        builds += 1;
        host.frame(turn, { type: "compose.status", turnId: turn.id, step: "layout", text: "Making a new block" });
        const result = await host.ownerBlocks.create(turn.ownerId, input);
        // A new block joins the catalog the next patch is checked against.
        if (result.ok) owned = null;
        return result;
      },
    },
  };
}
