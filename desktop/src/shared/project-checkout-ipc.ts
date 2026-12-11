import { z } from "zod/v4";
import {
  StudioCheckoutRefSchema,
  StudioCloneAttemptSchema,
  StudioCloneHereInputSchema,
  StudioCloneReadResultSchema,
  StudioCloneResultSchema,
  StudioComputerIdSchema,
  StudioProjectCatalogSchema,
  StudioProjectCheckoutErrorCodeSchema,
  StudioProjectHomeSchema,
  StudioProjectIdSchema,
  StudioProjectSchema,
  StudioResolveProjectCheckoutInputSchema,
  StudioResolvedProjectCheckoutSchema,
} from "@matrix-os/contracts/studio";

const SavedSshBinding = z.strictObject({
  computerId: StudioComputerIdSchema.refine((value) => value.startsWith("ssh:")),
  bindingId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
});
export type StudioSavedSshProjectBinding = z.infer<typeof SavedSshBinding>;
const ExpectedBinding = { expectedBinding: SavedSshBinding.optional() };

function operation<Request extends z.ZodType, Result extends z.ZodType>(request: Request, result: Result) {
  return {
    request,
    response: z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("ok"), result }),
      z.strictObject({ status: z.literal("error"), code: StudioProjectCheckoutErrorCodeSchema }),
    ]),
  };
}

export const STUDIO_PROJECT_CHECKOUT_INVOKE = {
  "studio:project-checkout-list": operation(z.strictObject({}), StudioProjectCatalogSchema),
  "studio:project-checkout-read": operation(z.strictObject({ projectId: StudioProjectIdSchema, ...ExpectedBinding }), StudioProjectSchema),
  "studio:project-checkout-resolve": operation(StudioResolveProjectCheckoutInputSchema.safeExtend(ExpectedBinding), StudioResolvedProjectCheckoutSchema),
  "studio:project-checkout-opened": operation(StudioCheckoutRefSchema.extend(ExpectedBinding), StudioProjectHomeSchema),
  "studio:project-checkout-clone": operation(StudioCloneHereInputSchema, StudioCloneResultSchema),
  "studio:project-checkout-clone-read": operation(StudioCloneAttemptSchema, StudioCloneReadResultSchema),
} as const;
