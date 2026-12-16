/**
 * A compose turn's draft (spec 2797 → Kernel generation pipeline, Concurrency).
 * The draft lives only in memory, one per turn and at most 256 KB; nothing in
 * it reaches Postgres before `views_commit`. Each `views_patch` is applied to a
 * copy and kept only when the result passes the schema and every hard rule.
 * Taste issues go back to the model to repair; the commit checks everything.
 *
 * Rebase: when the owner changed the view during the turn, the draft's ops are
 * replayed onto the owner's version only when the two touched different nodes,
 * and the result is checked node by node against both sides.
 */
import {
  BLACKBOARD_LIMITS,
  PatchError,
  SpaceSchema,
  applyPatchWithInverse,
  parseView,
  type BlackboardView,
  type JsonPatchOp,
  type Space,
  type SpacePatch,
  type ViewNode,
} from "@matrix-os/contracts/blackboard";
import type { ViewIssue } from "./validate.js";

export interface DraftIssue {
  rule: string;
  message: string;
  nodeId?: string;
}

export type DraftApply = { ok: true; issues: DraftIssue[] } | { ok: false; issues: DraftIssue[] };

const MAX_OUTLINE_LINES = 200;
/** Steps the last-round fallback may take: each restores or drops one block. */
const MAX_KEEP_STEPS = 30;

function issue(rule: string, message: string): DraftIssue[] {
  return [{ rule, message }];
}

function strip(issues: ViewIssue[]): DraftIssue[] {
  return issues.slice(0, 30).map(({ rule, message, nodeId }) => ({ rule, message, ...(nodeId ? { nodeId } : {}) }));
}

/** The starting point of a new view: an empty stack the model fills. */
export function emptyView(id: string): BlackboardView {
  return { id, kind: "app", name: "New view", apps: [], sources: {}, root: { id: "n_root", type: "layout.stack", children: [] } };
}

export class TurnDraft {
  readonly viewId: string;
  readonly isNew: boolean;
  /** The view as it was when the turn started, and its revision (null for a new view). */
  readonly base: BlackboardView;
  readonly baseRevision: number | null;
  doc: BlackboardView;
  readonly ops: JsonPatchOp[] = [];
  space: { patch: SpacePatch; baseRevision: number } | null = null;

  constructor(input: { viewId: string; isNew: boolean; base: BlackboardView; baseRevision: number | null }) {
    this.viewId = input.viewId;
    this.isNew = input.isNew;
    this.base = structuredClone(input.base);
    this.baseRevision = input.baseRevision;
    this.doc = structuredClone(input.base);
  }

  get changed(): boolean {
    return this.ops.length > 0 || this.space !== null;
  }

  apply(ops: JsonPatchOp[], check: (view: BlackboardView) => ViewIssue[]): DraftApply {
    if (this.ops.length + ops.length > BLACKBOARD_LIMITS.maxPatchOps) return { ok: false, issues: issue("max-ops", "This draft has too many steps. Commit it now.") };
    let next: BlackboardView;
    try {
      next = applyPatchWithInverse(this.doc, ops).document;
    } catch (error) {
      if (error instanceof PatchError) return { ok: false, issues: issue("patch", error.message) };
      throw error;
    }
    if (next.id !== this.viewId) return { ok: false, issues: issue("patch", "A view's id cannot change") };
    const parsed = parseView(next);
    if (!parsed.ok) return { ok: false, issues: parsed.issues.slice(0, 30) };
    const issues = check(parsed.view as BlackboardView);
    const hard = issues.filter((entry) => entry.kind === "hard");
    if (hard.length > 0) return { ok: false, issues: strip(hard) };
    this.doc = next;
    this.ops.push(...ops);
    return { ok: true, issues: strip(issues) };
  }

  /**
   * After the last repair round (spec 2797 → Steps 6): the draft minus what
   * still breaks a rule. Each step takes the first block the checker names: a
   * block this turn added is dropped, a block it changed is restored to the
   * stored version (keeping its children), and a container whose own content
   * is unchanged gives up its last changed child instead. The result is
   * committed only if it passes every rule and still changes something.
   * Returns what was left out, or null when nothing valid is left.
   */
  keepValid(check: (view: BlackboardView) => ViewIssue[]): string[] | null {
    const baseNodes = ownIndex(this.base);
    let doc = this.doc;
    const extra: JsonPatchOp[] = [];
    const leftOut: string[] = [];
    for (let step = 0; step < MAX_KEEP_STEPS; step += 1) {
      const target = check(doc).find((entry) => entry.nodeId)?.nodeId;
      if (target === undefined) break;
      const revert = revertStep(doc, target, baseNodes);
      if (!revert) return null;
      try {
        doc = applyPatchWithInverse(doc, [revert.op]).document;
      } catch (error) {
        if (error instanceof PatchError) return null;
        throw error;
      }
      extra.push(revert.op);
      if (!leftOut.includes(revert.label)) leftOut.push(revert.label);
    }
    if (check(doc).length > 0 || stable(doc) === stable(this.base)) return null;
    if (this.ops.length + extra.length > BLACKBOARD_LIMITS.maxPatchOps) return null;
    this.doc = doc;
    this.ops.push(...extra);
    return leftOut;
  }

  /** Stages a space change for the commit. `home` may name this turn's new view. */
  stageSpace(patch: SpacePatch, current: { space: Space; revision: number }): DraftApply {
    const merged = { ...(this.space?.patch ?? {}), ...patch };
    if (merged.views && [...merged.views].sort().join() !== [...current.space.views].sort().join()) {
      return { ok: false, issues: issue("space", "The space's views can only be reordered") };
    }
    const views = merged.views ?? current.space.views;
    const next = SpaceSchema.safeParse({ ...current.space, ...merged, views: this.isNew ? [...views, this.viewId] : views });
    if (!next.success) return { ok: false, issues: issue("space", "The space change is not valid") };
    this.space = { patch: merged, baseRevision: this.space?.baseRevision ?? current.revision };
    return { ok: true, issues: [] };
  }
}

/** JSON with sorted keys, so content compares equal whatever order patches wrote it in. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function own(node: ViewNode): Omit<ViewNode, "children"> {
  const { children: _children, ...rest } = node;
  return rest;
}

function ownIndex(view: BlackboardView): Map<string, Omit<ViewNode, "children">> {
  const index = new Map<string, Omit<ViewNode, "children">>();
  const stack: ViewNode[] = [view.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    index.set(node.id, own(node));
    stack.push(...(node.children ?? []));
  }
  return index;
}

function locate(root: ViewNode, id: string): { node: ViewNode; path: string } | null {
  const stack: Array<[ViewNode, string]> = [[root, "/root"]];
  while (stack.length > 0) {
    const [node, path] = stack.pop()!;
    if (node.id === id) return { node, path };
    (node.children ?? []).forEach((child, index) => stack.push([child, `${path}/children/${index}`]));
  }
  return null;
}

function revertStep(doc: BlackboardView, nodeId: string, base: Map<string, Omit<ViewNode, "children">>): { op: JsonPatchOp; label: string } | null {
  const found = locate(doc.root, nodeId);
  if (!found) return null;
  const { node, path } = found;
  const before = base.get(node.id);
  if (!before) {
    return path === "/root" ? null : { op: { op: "remove", path }, label: `the new ${node.type}` };
  }
  if (stable(own(node)) !== stable(before)) {
    return { op: { op: "replace", path, value: { ...before, ...(node.children ? { children: node.children } : {}) } }, label: `changes to ${before.type}` };
  }
  const children = node.children ?? [];
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index]!;
    const old = base.get(child.id);
    if (!old || stable(own(child)) !== stable(old)) return revertStep(doc, child.id, base);
  }
  return null;
}

/** Each node as its own content plus its children's ids, and each top-level field. */
function flatten(view: BlackboardView): Map<string, string> {
  const entries = new Map<string, string>();
  for (const key of ["kind", "name", "apps", "state"] as const) entries.set(`@${key}`, JSON.stringify(view[key] ?? null));
  for (const [name, source] of Object.entries(view.sources ?? {})) entries.set(`@source:${name}`, JSON.stringify(source));
  const stack: ViewNode[] = [view.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const { children, ...own } = node;
    entries.set(node.id, JSON.stringify({ ...own, children: (children ?? []).map((child) => child.id) }));
    stack.push(...(children ?? []));
  }
  return entries;
}

function touched(before: Map<string, string>, after: Map<string, string>): Set<string> {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return new Set([...keys].filter((key) => before.get(key) !== after.get(key)));
}

/** The draft's ops replayed onto the owner's newer version, or null when both touched the same node. */
export function rebaseDraft(draft: TurnDraft, current: BlackboardView): BlackboardView | null {
  const base = flatten(draft.base);
  const ours = flatten(draft.doc);
  const theirs = flatten(current);
  const mine = touched(base, ours);
  const owner = touched(base, theirs);
  for (const key of mine) if (owner.has(key)) return null;
  let rebased: BlackboardView;
  try {
    rebased = applyPatchWithInverse(current, draft.ops).document;
  } catch (error) {
    if (error instanceof PatchError) return null;
    throw error;
  }
  const result = flatten(rebased);
  for (const key of mine) if (result.get(key) !== ours.get(key)) return null;
  for (const key of owner) if (result.get(key) !== theirs.get(key)) return null;
  return rebased;
}

/** One line per node, indented by depth, for the model's context. */
export function outline(view: BlackboardView): string {
  const lines: string[] = [`${view.name} (${view.kind}); sources: ${Object.keys(view.sources ?? {}).join(", ") || "none"}`];
  const stack: Array<[ViewNode, number]> = [[view.root, 0]];
  while (stack.length > 0 && lines.length < MAX_OUTLINE_LINES) {
    const [node, depth] = stack.pop()!;
    const binds = Object.values(node.bind ?? {}).join(", ");
    lines.push(`${"  ".repeat(depth)}${node.id} ${node.type}${binds ? ` <- ${binds}` : ""}`);
    for (const child of [...(node.children ?? [])].reverse()) stack.push([child, depth + 1]);
  }
  return lines.join("\n");
}

/** The subtrees named by `nodeIds`; ids that do not exist are left out. */
export function subtrees(view: BlackboardView, nodeIds: readonly string[]): ViewNode[] {
  const wanted = new Set(nodeIds);
  const found: ViewNode[] = [];
  const stack: ViewNode[] = [view.root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (wanted.has(node.id)) found.push(node);
    else stack.push(...(node.children ?? []));
  }
  return found;
}
