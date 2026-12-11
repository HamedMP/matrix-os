import { z } from "zod/v4";

/** The colors a space's avatar can take. */
export const SPACE_COLORS = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#64748b"] as const;
export const SpaceStyleSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).optional(),
  color: z.enum(SPACE_COLORS).optional(),
  // One emoji or a short symbol in place of the letter.
  icon: z.string().min(1).max(8).optional(),
});
export type SpaceStyle = z.infer<typeof SpaceStyleSchema>;
