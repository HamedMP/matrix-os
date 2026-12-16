/**
 * The gateway side of the eight blackboard tools for one compose turn: the
 * `BlackboardToolDeps` the kernel tools are registered with. Reads may see
 * any of the owner's views; writes reach only the turn's own draft. Patches
 * stream to the owner's shells as `compose.op` and are never saved here.
 */
import type { BlackboardAskResult, BlackboardToolDeps, BlackboardToolResult } from "@matrix-os/kernel";
import type { BlackboardView, JsonPatchOp, Space } from "@matrix-os/contracts/blackboard";
import { outline, subtrees } from "./compose-drafts.js";
import type { ComposeTurn } from "./compose-turns.js";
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
}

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

export function createTurnTools(host: TurnHost, turn: ComposeTurn): BlackboardToolDeps {
  let patched = false;
  return {
    turnId: turn.id,
    ownerId: turn.ownerId,
    turns: { isLive: (ownerId, turnId) => host.isLive(ownerId, turnId) },
    views: {
      async catalog(types) {
        const blocks = host.blocks().map(compactBlock);
        if (!types?.length) return { blocks };
        const detail = types.flatMap((type) => {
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
      async create() {
        return { ok: false, code: "blocks_unavailable", message: "Owner-made blocks are not available yet. Use built-in blocks." };
      },
    },
  };
}
