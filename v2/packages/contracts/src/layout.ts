import { z } from "zod";

import { ComputerId, ProjectId, SpaceId } from "./ids.ts";

export const LayoutPlace = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("computer"), computerId: ComputerId }),
  z.strictObject({ kind: z.literal("project"), projectId: ProjectId }),
  z.strictObject({ kind: z.literal("space"), spaceId: SpaceId }),
  z.strictObject({ kind: z.literal("settings") }),
  z.strictObject({ kind: z.literal("projects") }),
  z.strictObject({ kind: z.literal("spaces") }),
  z.strictObject({ kind: z.literal("new-project") }),
  z.strictObject({ kind: z.literal("new-space") }),
]);
export type LayoutPlace = z.infer<typeof LayoutPlace>;

export const LayoutV1 = z.strictObject({
  version: z.literal(1),
  revision: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  places: z.array(LayoutPlace).max(64),
});
export type LayoutV1 = z.infer<typeof LayoutV1>;

export const LayoutWrite = z.strictObject({
  layout: LayoutV1,
  baseRevision: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type LayoutWrite = z.infer<typeof LayoutWrite>;

export const layoutConflictCode = -32009;
