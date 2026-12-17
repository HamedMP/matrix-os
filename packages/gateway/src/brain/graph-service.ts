import type { Kysely } from "kysely";
import {
  BRAIN_GRAPH_MAX_EDGES, BRAIN_GRAPH_MAX_NODES,
  type BrainGraph, type BrainGraphNode, type BrainGraphNodeType,
} from "@matrix-os/contracts/brain";
import type { BrainDatabase } from "./database.js";
import { BrainError } from "./errors.js";
import { linkTargetsFor } from "./indexer/markdown.js";
import type { VaultIndex } from "./indexer/vault-index.js";

const MAX_ITEMS = 50_000;
const MAX_LINK_ROWS = 200_000;
/** Edges kept while resolving links (one link may name several same-named notes). */
const MAX_EXPANDED_EDGES = 200_000;

export function graphNodeType(path: string): BrainGraphNodeType {
  if (path.startsWith("People/")) return "person";
  if (path.startsWith("Projects/")) return "project";
  if (path.startsWith("Daily/")) return "daily";
  return "note";
}

export interface GraphQuery {
  focus?: string;
  depth: number;
  types?: BrainGraphNodeType[];
  orphans: boolean;
}

/**
 * The note graph from the index: nodes are live notes, edges are resolved `[[links]]` (by path when
 * qualified, else by file name or title). Capped at 2,000 nodes and 8,000 edges, best-connected first, with an honest hidden count.
 */
export class BrainGraphService {
  constructor(private readonly db: Kysely<BrainDatabase>, private readonly index: VaultIndex, private readonly maxExpandedEdges = MAX_EXPANDED_EDGES) {}

  async graph(query: GraphQuery): Promise<BrainGraph> {
    const sourceId = await this.index.sourceId();
    const items = await this.db.selectFrom("brain_items").select(["id", "path", "title", "updated_at"])
      .where("source_id", "=", sourceId).where("deleted_at", "is", null).where("path", "is not", null)
      .limit(MAX_ITEMS).execute();
    const links = await this.db.selectFrom("brain_links as l").innerJoin("brain_items as i", "i.id", "l.from_item_id")
      .select(["l.from_item_id", "l.to_target"])
      .where("i.source_id", "=", sourceId).where("i.deleted_at", "is", null).where("l.kind", "=", "wikilink")
      .limit(MAX_LINK_ROWS + 1).execute();
    // Bounded read; a vault past the bound is reported (linksTruncated) instead of silently looking orphaned.
    const linksTruncated = links.length > MAX_LINK_ROWS;
    if (linksTruncated) links.length = MAX_LINK_ROWS;

    // The shared resolver (`linkTargetsFor`), the same rule backlinks use: a qualified link names one
    // path; a bare link resolves to every note with that file name or title, so two notes sharing a
    // name both show the link (neither looks orphaned).
    const byName = new Map<string, string[]>();
    for (const item of items) {
      for (const target of linkTargetsFor(item.path!, item.title)) {
        const ids = byName.get(target);
        if (!ids) byName.set(target, [item.id]);
        else ids.push(item.id);
      }
    }
    const adjacency = new Map<string, Set<string>>();
    const edgeKeys = new Set<string>();
    const allEdges: Array<{ source: string; target: string }> = [];
    // Same-name expansion is bounded while building, so many notes sharing one name cannot blow up
    // memory before the display caps apply; past the bound the graph reports linksTruncated.
    let expansionTruncated = false;
    for (const link of links) {
      if (expansionTruncated) break;
      for (const target of byName.get(link.to_target) ?? []) {
        if (allEdges.length >= this.maxExpandedEdges) { expansionTruncated = true; break; }
        if (target === link.from_item_id) continue;
        const key = `${link.from_item_id}>${target}`;
        if (edgeKeys.has(key)) continue;
        edgeKeys.add(key);
        allEdges.push({ source: link.from_item_id, target });
        for (const [a, b] of [[link.from_item_id, target], [target, link.from_item_id]] as const) {
          let set = adjacency.get(a);
          if (!set) { set = new Set(); adjacency.set(a, set); }
          set.add(b);
        }
      }
    }

    const typeCounts: Record<BrainGraphNodeType, number> = { note: 0, person: 0, project: 0, daily: 0 };
    const nodesById = new Map<string, BrainGraphNode>();
    for (const item of items) {
      const type = graphNodeType(item.path!);
      typeCounts[type]++;
      nodesById.set(item.id, {
        id: item.id, path: item.path!, title: item.title, type,
        linkCount: adjacency.get(item.id)?.size ?? 0, updatedAt: new Date(item.updated_at).toISOString(),
      });
    }

    let candidates: BrainGraphNode[];
    let focusId: string | null = null;
    if (query.focus) {
      focusId = items.find((item) => item.path === query.focus)?.id ?? null;
      if (!focusId) throw new BrainError("not_found");
      const seen = new Set([focusId]);
      let frontier = [focusId];
      for (let level = 0; level < query.depth; level++) {
        const next: string[] = [];
        for (const id of frontier) for (const neighbour of adjacency.get(id) ?? []) if (!seen.has(neighbour)) { seen.add(neighbour); next.push(neighbour); }
        frontier = next;
      }
      candidates = [...seen].map((id) => nodesById.get(id)!).filter(Boolean);
    } else {
      candidates = [...nodesById.values()];
    }
    candidates = candidates.filter((node) => (!query.types || query.types.includes(node.type) || node.id === focusId)
      && (query.orphans || node.linkCount > 0 || node.id === focusId));
    candidates.sort((a, b) => (a.id === focusId ? -1 : b.id === focusId ? 1 : b.linkCount - a.linkCount || a.path.localeCompare(b.path)));
    const nodes = candidates.slice(0, BRAIN_GRAPH_MAX_NODES);
    const included = new Set(nodes.map((node) => node.id));
    // Counted before the response cap, so edges it drops are reported instead of silently missing.
    const visible = allEdges.filter((edge) => included.has(edge.source) && included.has(edge.target));
    const edges = visible.slice(0, BRAIN_GRAPH_MAX_EDGES);
    const hiddenEdgeCount = visible.length - edges.length;
    return {
      nodes, edges, hiddenCount: candidates.length - nodes.length, typeCounts, focus: query.focus ?? null,
      linksTruncated: linksTruncated || expansionTruncated || hiddenEdgeCount > 0, hiddenEdgeCount,
    };
  }
}
