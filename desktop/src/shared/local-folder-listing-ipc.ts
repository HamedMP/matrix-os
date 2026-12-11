import { z } from "zod/v4";
import { studioComputerKind, StudioComputerIdSchema, StudioFolderBrowserErrorCodeSchema, StudioListFoldersRequestSchema, StudioListFoldersResultSchema } from "@matrix-os/contracts/studio";
import { LOCAL_MACHINES_MAX } from "./local-terminals";

export const NATIVE_FOLDER_LISTING_CHANNEL = "studio:list-folders";
export const SSH_FOLDER_INVENTORY_CHANNEL = "studio:ssh-folder-inventory";
const BindingId = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const SavedSshFolderBinding = z.strictObject({
  computerId: StudioComputerIdSchema.refine((id) => studioComputerKind(id) === "ssh"), bindingId: BindingId,
});
export type SavedSshFolderBinding = z.infer<typeof SavedSshFolderBinding>;

export const LOCAL_FOLDER_LISTING_INVOKE = {
  [NATIVE_FOLDER_LISTING_CHANNEL]: {
    request: StudioListFoldersRequestSchema.extend({
      computerId: StudioComputerIdSchema.refine((id) => studioComputerKind(id) !== "matrix"),
      bindingId: BindingId.optional(),
    }),
    response: StudioListFoldersResultSchema,
  },
  [SSH_FOLDER_INVENTORY_CHANNEL]: {
    request: z.strictObject({}),
    response: z.discriminatedUnion("status", [
      z.strictObject({ status: z.literal("ok"), bindings: z.array(SavedSshFolderBinding).max(LOCAL_MACHINES_MAX)
        .refine((rows) => new Set(rows.map(({ computerId }) => computerId)).size === rows.length) }),
      z.strictObject({ status: z.literal("error"), code: StudioFolderBrowserErrorCodeSchema }),
    ]),
  },
} as const;
