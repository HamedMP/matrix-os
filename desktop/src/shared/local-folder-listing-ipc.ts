import { studioComputerKind, StudioComputerIdSchema, StudioListFoldersRequestSchema, StudioListFoldersResultSchema } from "@matrix-os/contracts/studio";

export const NATIVE_FOLDER_LISTING_CHANNEL = "studio:list-folders";

export const LOCAL_FOLDER_LISTING_INVOKE = {
  [NATIVE_FOLDER_LISTING_CHANNEL]: {
    request: StudioListFoldersRequestSchema.extend({ computerId: StudioComputerIdSchema.refine((id) => studioComputerKind(id) !== "matrix") }),
    response: StudioListFoldersResultSchema,
  },
} as const;
