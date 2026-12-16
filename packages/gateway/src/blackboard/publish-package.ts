/**
 * Gallery packages (spec 2797 → Sharing and publishing; Security → Shared
 * specs). Packing keeps design and bindings and drops everything else: no
 * source results ever enter a package, and a view's `state` (owner-picked
 * values such as a selected id) is left out. Owner-made blocks travel as
 * manifest and source.
 *
 * Opening is the importer's side and trusts nothing: every view is parsed
 * and checked by the importer's validator with every taste-rule override
 * removed, view ids are replaced (and references to them rewritten), the
 * theme loses its contrast override and must pass contrast, and every
 * owner-made block a view names must travel with it. The review lists what
 * the host prompt shows before install: risky scopes, the apps whose tables
 * the views read, and the bridge powers blocks ask for (they start ungranted).
 */
import { lstat, readFile } from "node:fs/promises";
import { isAppOsRiskyScope, type AppOsRiskyScope, type AppOsScope } from "@matrix-os/contracts/app-os";
import {
  OWNER_BLOCK_CAPABILITIES,
  OWNER_BLOCK_LIMITS,
  OWNER_BLOCK_TYPE,
  ownerBlockAppSlug,
  ownerBlockSlug,
  parseView,
  type BlackboardView,
  type ComposerSettings,
  type GalleryPackage,
  type OwnerBlockCapability,
  type OwnerBlockInfo,
  type OwnerBlockPackage,
  type Theme,
  type ViewNode,
} from "@matrix-os/contracts/blackboard";
import { resolveBlackboardTheme } from "@matrix-os/blocks/theme-check";
import { resolveWithinHome } from "../path-security.js";
import { requiredViewScopes } from "./ops/scopes.js";
import { validateView, type BlockCatalog } from "./validate.js";

export interface PackageIssue {
  rule: string;
  message: string;
}

export interface ImportReview {
  risky: AppOsRiskyScope[];
  apps: string[];
  capabilities: OwnerBlockCapability[];
}

export interface OpenedPackage {
  kind: GalleryPackage["kind"];
  views: BlackboardView[];
  home: string | null;
  theme: Theme | null;
  composer: ComposerSettings | null;
  blocks: OwnerBlockPackage[];
  review: ImportReview;
}

/** A view as it travels: its design and bindings, without state. */
export function packView(view: BlackboardView): Record<string, unknown> {
  const { state: _state, ...rest } = view;
  return structuredClone(rest) as Record<string, unknown>;
}

/** Owner-made block types the views name. */
export function ownerTypes(views: readonly BlackboardView[]): string[] {
  const found = new Set<string>();
  for (const view of views) {
    const stack: ViewNode[] = [view.root];
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (OWNER_BLOCK_TYPE.test(node.type)) found.add(node.type);
      stack.push(...(node.children ?? []));
    }
  }
  return [...found].sort();
}

/** A built block's source, read without following links and within the size cap. Null when missing. */
export async function readBlockSource(homePath: string, type: string): Promise<string | null> {
  const slug = ownerBlockSlug(type);
  const path = slug ? resolveWithinHome(homePath, `apps/${ownerBlockAppSlug(slug)}/src/Block.jsx`) : null;
  if (!path) return null;
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > OWNER_BLOCK_LIMITS.sourceBytes) return null;
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** The owner's blocks the views use, as packages. Null when one cannot be read. */
export async function packBlocks(homePath: string, owned: readonly OwnerBlockInfo[], types: readonly string[]): Promise<OwnerBlockPackage[] | null> {
  const packages: OwnerBlockPackage[] = [];
  for (const type of types) {
    const block = owned.find((entry) => entry.type === type);
    const source = block ? await readBlockSource(homePath, type) : null;
    if (!block || !source) return null;
    packages.push({ manifest: block.manifest, source });
  }
  return packages;
}

/** Removes every taste-rule override, wherever it sits. */
function stripOverrides(node: ViewNode): ViewNode {
  const { override: _override, children, ...rest } = node;
  return { ...rest, ...(children ? { children: children.map(stripOverrides) } : {}) };
}

/** Replaces exact string values equal to an old view id, at any depth. */
function remap(value: unknown, ids: ReadonlyMap<string, string>, depth = 0): unknown {
  if (depth > 64) return value;
  if (typeof value === "string") return ids.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => remap(item, ids, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item, ids, depth + 1)]));
  }
  return value;
}

/** The importer's checks. `newId` mints the importer's view ids. */
export function openPackage(pkg: GalleryPackage, options: { catalog: BlockCatalog; newId: () => string }): { ok: true; opened: OpenedPackage } | { ok: false; issues: PackageIssue[] } {
  const payloads = pkg.kind === "view" ? [pkg.view] : pkg.kind === "space" ? pkg.views : [];
  const blocks = pkg.kind === "block" ? [pkg.block] : pkg.blocks;
  const ids = new Map<string, string>();
  for (const payload of payloads) {
    if (typeof payload.id !== "string" || ids.has(payload.id)) return { ok: false, issues: [{ rule: "schema", message: "A view in this package has no id or a repeated id" }] };
    ids.set(payload.id, options.newId());
  }
  const issues: PackageIssue[] = [];
  const views: BlackboardView[] = [];
  for (const payload of payloads) {
    const { state: _state, ...rest } = remap(payload, ids) as Record<string, unknown>;
    const parsed = parseView(rest);
    if (!parsed.ok) {
      issues.push(...parsed.issues.slice(0, 10).map(({ rule, message }) => ({ rule, message })));
      continue;
    }
    const view = { ...(parsed.view as BlackboardView), root: stripOverrides(parsed.view.root as ViewNode) };
    issues.push(...validateView(view, { catalog: options.catalog, author: "owner" }).slice(0, 10).map(({ rule, message }) => ({ rule, message })));
    views.push(view);
  }
  const carried = new Set(blocks.map((block) => block.manifest.type));
  for (const type of ownerTypes(views)) {
    if (!carried.has(type)) issues.push({ rule: "unknown-type", message: `${type} is not in this package` });
  }
  let theme: Theme | null = null;
  if (pkg.kind === "space") {
    const { override: _override, ...looks } = pkg.theme;
    if (resolveBlackboardTheme(looks).issues.length > 0) issues.push({ rule: "contrast", message: "The space's theme is too faint to read" });
    theme = looks;
  }
  if (issues.length > 0) return { ok: false, issues: issues.slice(0, 30) };

  const blockScopes = new Map(blocks.map((block) => [block.manifest.type, block.manifest.scopes as readonly AppOsScope[]]));
  const risky = new Set<AppOsRiskyScope>();
  for (const view of views) {
    for (const scope of requiredViewScopes(view, (type) => blockScopes.get(type))) if (isAppOsRiskyScope(scope)) risky.add(scope);
  }
  for (const block of blocks) for (const scope of block.manifest.scopes) if (isAppOsRiskyScope(scope)) risky.add(scope);
  const asked = new Set(blocks.flatMap((block) => block.manifest.capabilities));
  return {
    ok: true,
    opened: {
      kind: pkg.kind, views, blocks, theme,
      home: pkg.kind === "space" && pkg.home ? ids.get(pkg.home) ?? null : null,
      composer: pkg.kind === "space" ? pkg.composer : null,
      review: {
        risky: [...risky].sort(),
        apps: [...new Set(views.flatMap((view) => view.apps ?? []))].sort(),
        capabilities: OWNER_BLOCK_CAPABILITIES.filter((capability) => asked.has(capability)),
      },
    },
  };
}
