import { z } from "zod/v4";
import { StudioListFoldersRequestSchema, StudioListFoldersResultSchema } from "@matrix-os/contracts/studio";

export const LOCAL_FOLDER_LISTING_CHANNEL = "studio:list-local-folders";

export const LOCAL_FOLDER_LISTING_INVOKE = {
  [LOCAL_FOLDER_LISTING_CHANNEL]: {
    request: StudioListFoldersRequestSchema.extend({ computerId: z.literal("local") }),
    response: StudioListFoldersResultSchema,
  },
} as const;
