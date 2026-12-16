/** A space is one owner's OS: theme, home view, view order and composer settings (spec 2797 → View spec → Space). */
import { z } from "zod/v4";
import { BLACKBOARD_LIMITS } from "#blackboard/limits";
import { TurnIdSchema } from "#blackboard/node";
import { ViewIdSchema } from "#blackboard/view";

export const THEME_PRESETS = ["night", "studio", "paper", "ember", "grove", "contrast"] as const;
export const STATUS_STATES = ["working", "needs-you", "done", "failed", "idle"] as const;

const HexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

export const ThemeSchema = z.strictObject({
  preset: z.enum(THEME_PRESETS),
  overrides: z
    .strictObject({
      accent: HexColorSchema.optional(),
      radius: z.enum(["sharp", "soft", "round"]).optional(),
      density: z.enum(["compact", "calm", "airy"]).optional(),
      type: z.enum(["sans", "serif", "mono", "rounded"]).optional(),
      ground: z.enum(["flat", "grain", "glow"]).optional(),
      motion: z.enum(["none", "calm", "lively"]).optional(),
    })
    .optional(),
  /** The five status states are fixed; their words and colours are the owner's (spec → Component registry). */
  status: z
    .strictObject({
      words: z.partialRecord(z.enum(STATUS_STATES), z.string().trim().min(1).max(24)).optional(),
      colors: z.partialRecord(z.enum(STATUS_STATES), HexColorSchema).optional(),
    })
    .optional(),
  /**
   * The owner asked for a theme that fails the contrast rule (a taste rule).
   * A compose turn records its own id; the owner's own edits may leave it out.
   * The gateway keeps a failing theme only with this, and warns.
   */
  override: z.array(z.strictObject({ rule: z.literal("contrast"), turnId: TurnIdSchema.optional() })).max(1).optional(),
});
export type Theme = z.infer<typeof ThemeSchema>;

/**
 * Composer settings. The host draws the composer from these; there is no value
 * that hides it, only `orb`, which collapses it (spec → Protected core).
 */
export const ComposerSettingsSchema = z.strictObject({
  rest: z.enum(["center", "bottom", "orb"]),
  voice: z.enum(["tap", "hold", "always"]),
  model: z.union([z.literal("auto"), z.string().regex(/^[A-Za-z0-9._:/@-]{1,120}$/)]),
  style: z
    .strictObject({
      shape: z.enum(["pill", "round", "square"]).optional(),
      size: z.enum(["sm", "md", "lg"]).optional(),
      anchor: z.enum(["bottom-center", "bottom-left", "bottom-right", "top-center", "center", "left", "right"]).optional(),
      orb: z.enum(["ember", "ivory", "accent"]).optional(),
    })
    .optional(),
});
export type ComposerSettings = z.infer<typeof ComposerSettingsSchema>;

export const SpaceSchema = z
  .strictObject({
    /** Null until the first view exists: an empty space is what shows the empty board. */
    home: ViewIdSchema.nullable(),
    views: z.array(ViewIdSchema).max(BLACKBOARD_LIMITS.maxViewsPerSpace),
    theme: ThemeSchema,
    composer: ComposerSettingsSchema,
  })
  .refine((space) => new Set(space.views).size === space.views.length, "A view appears twice in the space")
  .refine((space) => space.home === null || space.views.includes(space.home), "The home view must be one of the space's views");
export type Space = z.infer<typeof SpaceSchema>;

/** A change to the space. `views` may only reorder the existing views; creating and deleting views goes through the view routes. */
export const SpacePatchSchema = z.strictObject({
  home: ViewIdSchema.nullable().optional(),
  views: z.array(ViewIdSchema).max(BLACKBOARD_LIMITS.maxViewsPerSpace).optional(),
  theme: ThemeSchema.optional(),
  composer: ComposerSettingsSchema.optional(),
});
export type SpacePatch = z.infer<typeof SpacePatchSchema>;
