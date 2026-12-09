import { z } from "zod/v4";

/**
 * Simple mode (spec 2799, Figma section 52). Typed shapes the Simple pages read. Phase 1 serves
 * them from fixtures; the WS-4/WS-6 producers fill them later through SDK operations (D14/D15).
 * Every list is bounded; strings are display text only, never ids of other owners.
 */
const Text = (max: number) => z.string().trim().min(1).max(max);
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const SIMPLE_MODE_LIMITS = { cardItemsMax: 3, suggestionsMax: 3, automationsMax: 50, chartPointsMax: 31, sourcesMax: 8 } as const;

/** The kind picks the row icon; the shell never renders a raw icon name. */
export const SimpleItemKindSchema = z.enum(["payment", "message", "check", "report", "sync", "document"]);
export type SimpleItemKind = z.infer<typeof SimpleItemKindSchema>;

export const SimpleOrgSchema = z.strictObject({
  name: Text(80),
  initials: z.string().trim().min(1).max(3),
  team: Text(60),
  person: Text(80),
});

export const SimpleNavCountsSchema = z.strictObject({
  approvals: z.number().int().nonnegative(),
  tasks: z.number().int().nonnegative(),
});

export const SimpleApprovalItemSchema = z.strictObject({ id: Id, kind: SimpleItemKindSchema, title: Text(120), detail: Text(160) });
export const SimpleRunningItemSchema = z.strictObject({
  id: Id, kind: SimpleItemKindSchema, title: Text(120), detail: Text(160), state: z.enum(["running", "scheduled"]),
});
export const SimpleDoneItemSchema = z.strictObject({ id: Id, kind: SimpleItemKindSchema, title: Text(120), savedMinutes: z.number().int().nonnegative() });

export const SimpleHomeSchema = z.strictObject({
  firstName: Text(60),
  needApproval: z.number().int().nonnegative(),
  doneYesterday: z.number().int().nonnegative(),
  suggestions: z.array(Text(120)).max(SIMPLE_MODE_LIMITS.suggestionsMax),
  needsYourOk: z.array(SimpleApprovalItemSchema).max(SIMPLE_MODE_LIMITS.cardItemsMax),
  running: z.array(SimpleRunningItemSchema).max(SIMPLE_MODE_LIMITS.cardItemsMax),
  doneToday: z.array(SimpleDoneItemSchema).max(SIMPLE_MODE_LIMITS.cardItemsMax),
});
export type SimpleHome = z.infer<typeof SimpleHomeSchema>;

export const SimpleAutomationSchema = z.strictObject({
  id: Id,
  name: Text(120),
  trigger: Text(160),
  runs: z.number().int().nonnegative(),
  savedMinutesPerWeek: z.number().int().nonnegative(),
  enabled: z.boolean(),
  revision: z.number().int().positive(),
});
export type SimpleAutomation = z.infer<typeof SimpleAutomationSchema>;
export const SimpleAutomationListSchema = z.strictObject({ items: z.array(SimpleAutomationSchema).max(SIMPLE_MODE_LIMITS.automationsMax) });

export const SimpleResultSchema = z.strictObject({
  id: Id,
  title: Text(120),
  status: z.enum(["done", "running", "failed"]),
  summary: Text(600),
  chart: z.strictObject({
    unit: z.enum(["currency", "count"]),
    points: z.array(z.strictObject({ label: Text(12), value: z.number().nonnegative() })).max(SIMPLE_MODE_LIMITS.chartPointsMax),
  }).nullable(),
  sources: z.array(z.strictObject({ name: Text(60), detail: z.string().trim().max(60), kind: z.enum(["crm", "payments", "sheet", "email", "other"]) })).max(SIMPLE_MODE_LIMITS.sourcesMax),
});
export type SimpleResult = z.infer<typeof SimpleResultSchema>;

export const SetAutomationEnabledSchema = z.strictObject({ enabled: z.boolean(), baseRevision: z.number().int().positive() });

/** The Simple pages read only this interface (phase 1: fixtures; phase 2: SDK operations). */
export interface SimpleModeClient {
  org(signal?: AbortSignal): Promise<z.infer<typeof SimpleOrgSchema>>;
  counts(signal?: AbortSignal): Promise<z.infer<typeof SimpleNavCountsSchema>>;
  home(signal?: AbortSignal): Promise<SimpleHome>;
  automations(signal?: AbortSignal): Promise<z.infer<typeof SimpleAutomationListSchema>>;
  /** Rejects with `revision_conflict` (carrying `current`) when someone else changed it first. */
  setAutomationEnabled(id: string, body: z.infer<typeof SetAutomationEnabledSchema>): Promise<SimpleAutomation>;
  result(id: string, signal?: AbortSignal): Promise<SimpleResult>;
}

export class SimpleModeConflictError extends Error {
  readonly code = "revision_conflict";
  constructor(readonly current: SimpleAutomation) { super("revision_conflict"); }
}
