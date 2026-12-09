import { z } from "zod/v4";

/**
 * Matrix memory (spec 2783 R14–R17). `umem_` ids keep Matrix memories distinct from rabbit `mem_` ids in
 * federated lists, logs and routes. Every schema is strict; memory content never goes to logs or analytics.
 */
export const MemoryIdSchema = z.string().regex(/^umem_[A-Za-z0-9_-]{8,64}$/);
export const MemoryKindSchema = z.enum(["preference", "fact", "instruction", "episode"]);
export const MemoryScopeSchema = z.enum(["everywhere", "project", "private"]);
export const MemoryStateSchema = z.enum(["active", "suggested", "forgotten"]);
export const MemorySourceKindSchema = z.enum(["chat", "onboarding", "file", "app", "import", "legacy_kernel"]);
export const MemoryTabSchema = z.enum(["all", "pinned", "about_you", "work", "rabbits"]);

const MAX_CONTENT_BYTES = 4_096;
export const MemoryContentSchema = z.string().trim().min(1)
  .refine((value) => new TextEncoder().encode(value).byteLength <= MAX_CONTENT_BYTES, "Memory is too long");
const RefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/);

export const MemorySourceSchema = z.object({
  kind: MemorySourceKindSchema,
  ref: RefSchema.optional(),
  /** Short human label: the chat title, "Her onboarding", "the repo README". */
  label: z.string().trim().min(1).max(200),
}).strict();

export const MemoryItemSchema = z.object({
  id: MemoryIdSchema,
  kind: MemoryKindSchema,
  content: MemoryContentSchema,
  scope: MemoryScopeSchema,
  scopeRef: RefSchema.optional(),
  source: MemorySourceSchema,
  state: MemoryStateSchema,
  pinned: z.boolean(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  useCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  lastUsedAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict();
export type MemoryItem = z.infer<typeof MemoryItemSchema>;
export type MemoryTab = z.infer<typeof MemoryTabSchema>;
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;
export type MemoryKind = z.infer<typeof MemoryKindSchema>;
export type MemorySource = z.infer<typeof MemorySourceSchema>;

export const MemoryCursorSchema = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
export const MemoryListQuerySchema = z.object({
  tab: MemoryTabSchema.default("all"),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: MemoryCursorSchema.optional(),
  /** `suggested` lists suggestions awaiting Keep or Dismiss. */
  state: z.enum(["active", "suggested"]).default("active"),
  /** Only memories learned from this source (a chat id): the in-chat "Remembered" notices. */
  sourceRef: RefSchema.optional(),
  /** Both active and suggested, newest first: what a chat just taught Matrix. */
  includeSuggested: z.coerce.boolean().optional(),
}).strict();
export type MemoryListQuery = z.input<typeof MemoryListQuerySchema>;

export const MemoryTabCountsSchema = z.object({
  all: z.number().int().min(0), pinned: z.number().int().min(0),
  about_you: z.number().int().min(0), work: z.number().int().min(0),
}).strict();
export type MemoryTabCounts = z.infer<typeof MemoryTabCountsSchema>;

export const MemoryListResponseSchema = z.object({
  items: z.array(MemoryItemSchema).max(100),
  counts: MemoryTabCountsSchema,
  suggestedCount: z.number().int().min(0),
  nextCursor: MemoryCursorSchema.optional(),
  paused: z.boolean(),
}).strict();
export type MemoryListResponse = z.infer<typeof MemoryListResponseSchema>;

export const MemoryPatchSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  content: MemoryContentSchema.optional(),
  pinned: z.boolean().optional(),
  scope: MemoryScopeSchema.optional(),
  scopeRef: RefSchema.nullable().optional(),
}).strict().refine((value) => value.content !== undefined || value.pinned !== undefined || value.scope !== undefined || value.scopeRef !== undefined,
  "Nothing to change");
export type MemoryPatch = z.infer<typeof MemoryPatchSchema>;

export const MemoryForgetSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  /** "Forget and don't learn it again": also adds a suppression rule. */
  suppress: z.boolean(),
  clientRequestId: z.string().regex(/^req_[A-Za-z0-9_-]{8,128}$/),
}).strict();
export type MemoryForget = z.infer<typeof MemoryForgetSchema>;

export const MemoryRevisionRequestSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();

export const MemoryRememberSchema = z.object({
  content: MemoryContentSchema,
  kind: MemoryKindSchema,
  scope: MemoryScopeSchema.default("everywhere"),
  scopeRef: RefSchema.optional(),
  source: MemorySourceSchema,
  /** Grounded in the owner's own words → active; anything else → suggested (R15). */
  state: z.enum(["active", "suggested"]).default("suggested"),
  pinned: z.boolean().default(false),
}).strict();
export type MemoryRemember = z.input<typeof MemoryRememberSchema>;

export const MemorySettingsSchema = z.object({
  paused: z.boolean(),
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
}).strict();
export type MemorySettings = z.infer<typeof MemorySettingsSchema>;
export const MemorySettingsUpdateSchema = z.object({
  baseRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  paused: z.boolean(),
}).strict();

export const MemoryUsageSchema = z.object({
  consumerKind: z.enum(["chat", "rabbit", "kernel"]),
  consumerId: RefSchema,
  label: z.string().max(200).optional(),
  lastUsedAt: z.string().datetime(),
}).strict();
export const MemoryUsagesResponseSchema = z.object({ usages: z.array(MemoryUsageSchema).max(50) }).strict();
export type MemoryUsage = z.infer<typeof MemoryUsageSchema>;

export const MemoryItemResponseSchema = z.object({ item: MemoryItemSchema }).strict();

/** Pure tab derivation shared by the gateway count query, Web, Electron and WS-17. */
export function memoryTabsFor(item: Pick<MemoryItem, "kind" | "scope" | "pinned">): Array<Exclude<MemoryTab, "rabbits">> {
  const tabs: Array<Exclude<MemoryTab, "rabbits">> = ["all"];
  if (item.pinned) tabs.push("pinned");
  if (item.scope === "project" || item.kind === "instruction") tabs.push("work");
  else tabs.push("about_you");
  return tabs;
}

/** Scope chip copy (L12.1): "Everywhere", "Project · x", "Private · never shared". */
export function memoryScopeLabel(item: Pick<MemoryItem, "scope" | "scopeRef">): string {
  if (item.scope === "project") return `Project · ${item.scopeRef ?? "unknown"}`;
  if (item.scope === "private") return "Private · never shared";
  return "Everywhere";
}

/** Source line (L12.1): "Pinned · learned in “Plan my week” · Dec 5". */
export function memorySourceLine(item: Pick<MemoryItem, "source" | "pinned" | "createdAt">, locale = "en-US"): string {
  const date = new Date(item.createdAt).toLocaleDateString(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  const origin = (() => {
    switch (item.source.kind) {
      case "chat": return `Learned in “${item.source.label}”`;
      case "onboarding": return `Learned in ${item.source.label}`;
      case "file": return `From ${item.source.label}`;
      case "import": return `Imported from ${item.source.label}`;
      case "legacy_kernel": return "Remembered before memory controls";
      case "app": return `From ${item.source.label}`;
    }
  })();
  const line = `${origin} · ${date}`;
  return item.pinned ? `Pinned · ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line;
}

/** Resource caps (spec 2783 "Resource management"). */
export const MEMORY_MAX_ACTIVE = 5_000;
export const MEMORY_MAX_PINNED = 50;
export const MEMORY_MAX_SUPPRESSIONS = 1_000;
export const MEMORY_MAX_USAGES_PER_ITEM = 50;
