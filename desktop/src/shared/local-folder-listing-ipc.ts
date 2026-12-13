import { z } from "zod/v4";
import { STUDIO_LOCAL_COMPUTER_ID, StudioListFoldersRequestSchema, StudioListFoldersResultSchema } from "@matrix-os/contracts/studio";

export const NATIVE_FOLDER_LISTING_CHANNEL = "studio:list-folders";
export const LOCAL_FOLDER_LISTING_INVOKE = {
  [NATIVE_FOLDER_LISTING_CHANNEL]: {
    request: StudioListFoldersRequestSchema.extend({ computerId: z.literal(STUDIO_LOCAL_COMPUTER_ID) }),
    response: StudioListFoldersResultSchema,
  },
} as const;
