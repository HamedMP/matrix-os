/**
 * Owner-made blocks (spec 2797 → Owner-made blocks, rung 3 of the change
 * ladder). `block.json` has the shape of `BlockManifest` with the zod objects
 * written as JSON Schema, plus the block's App OS scopes and the bridge
 * capabilities it asks for. A node uses it by type, `owner.<slug>`.
 *
 * The bundle lives in `home/apps/block-<slug>` (the `block-` prefix keeps it
 * clear of every default app the home template may add later).
 */
import { z } from "zod/v4";
import { AppOsScopeSchema } from "#app-os/scopes";
import { OWNER_BLOCK_TYPE } from "#blackboard/node";
import { parseShape, ShapeSyntaxError } from "#blackboard/shape";

export const OWNER_BLOCK_LIMITS = Object.freeze({
  /** Owner-made blocks one owner may keep. */
  perOwner: 100,
  /** The built bundle (`dist/`). */
  bundleBytes: 2 * 1024 * 1024,
  buildTimeoutMs: 120_000,
  /** Unreferenced builds older than this are removed by the daily sweep. */
  unusedDays: 30,
  sourceBytes: 256 * 1024,
  manifestBytes: 32 * 1024,
  maxEvents: 10,
  maxBinds: 12,
});

/**
 * Bridge powers beyond `props`, `theme` and `emit`. A block has one only when
 * its manifest asks for it and the owner approved it in a host prompt; a block
 * imported from the gallery starts with none.
 */
export const OWNER_BLOCK_CAPABILITIES = ["db", "data", "service", "integrations", "proxyFetch"] as const;
export const OwnerBlockCapabilitySchema = z.enum(OWNER_BLOCK_CAPABILITIES);
export type OwnerBlockCapability = z.infer<typeof OwnerBlockCapabilitySchema>;

export const OWNER_BLOCK_CAPABILITY_LABELS: Record<OwnerBlockCapability, string> = {
  db: "Read and change its app tables",
  data: "Keep its own saved values",
  service: "Call your connected services",
  integrations: "See your connected services",
  proxyFetch: "Fetch pages from the web",
};

const BLOCK_CATEGORIES = ["layout", "data", "chart", "chat", "agent", "app", "nav", "input", "code", "system"] as const;
const Key = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
const Line = (max: number) => z.string().trim().min(1).max(max);
/** A JSON Schema object, kept small; the host never executes it. */
const JsonSchemaObject = z.record(z.string().max(40), z.unknown())
  .refine((value) => JSON.stringify(value).length <= 8 * 1024, "Schema too large");

const ShapeText = z.string().max(200).refine((text) => {
  try {
    parseShape(text);
    return true;
  } catch (error) {
    if (error instanceof ShapeSyntaxError) return false;
    throw error;
  }
}, "Not a data shape");

export const OwnerBlockTypeSchema = z.string().max(64).regex(OWNER_BLOCK_TYPE, "Owner-made blocks are owner.<slug>");

export const OwnerBlockManifestSchema = z.strictObject({
  type: OwnerBlockTypeSchema,
  version: z.int().min(1).max(10_000).default(1),
  category: z.enum(BLOCK_CATEGORIES),
  summary: Line(160),
  props: JsonSchemaObject.optional(),
  binds: z.record(Key, ShapeText).refine((value) => Object.keys(value).length <= OWNER_BLOCK_LIMITS.maxBinds, "Too many bindings").default({}),
  events: z.record(Key, JsonSchemaObject).refine((value) => Object.keys(value).length <= OWNER_BLOCK_LIMITS.maxEvents, "Too many events").default({}),
  size: z.strictObject({ minSpan: z.int().min(1).max(12), idealSpan: z.int().min(1).max(12), minHeight: z.int().min(0).max(2000) }),
  use: z.array(Line(120)).max(4).default([]),
  avoid: z.array(Line(120)).max(4).default([]),
  empty: Line(120),
  a11y: z.strictObject({ role: Line(40), label: Line(80) }),
  /** App OS scopes the block needs; they join the scope list of every view that uses it. */
  scopes: z.array(AppOsScopeSchema).max(10).default([]),
  /** Bridge powers the block asks for; each needs the owner's approval. */
  capabilities: z.array(OwnerBlockCapabilitySchema).max(OWNER_BLOCK_CAPABILITIES.length).default([]),
  forkedFrom: z.strictObject({ type: z.string().max(64), version: z.int().min(1).max(10_000) }).optional(),
});
export type OwnerBlockManifest = z.infer<typeof OwnerBlockManifestSchema>;

/** `owner.radial-clock` → `radial-clock`. */
export function ownerBlockSlug(type: string): string | null {
  return OWNER_BLOCK_TYPE.test(type) ? type.slice("owner.".length) : null;
}

/** The app directory and app slug of an owner-made block. */
export function ownerBlockAppSlug(slug: string): string {
  return `block-${slug}`;
}

/** What the shell reads to draw an owner-made block. */
export interface OwnerBlockInfo {
  type: string;
  appSlug: string;
  revision: number;
  manifest: OwnerBlockManifest;
  origin: "owner" | "gallery";
  /** Capabilities the owner approved. Never more than the manifest asks for. */
  grants: OwnerBlockCapability[];
}

/** Grants that still count: approved by this owner and still asked for. */
export function effectiveGrants(requested: readonly OwnerBlockCapability[], approved: readonly OwnerBlockCapability[]): OwnerBlockCapability[] {
  return OWNER_BLOCK_CAPABILITIES.filter((capability) => requested.includes(capability) && approved.includes(capability));
}
