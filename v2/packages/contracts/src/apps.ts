import { z } from "zod";

import { FilePath, MediaUrlResult } from "./files.ts";
import { ComputerId } from "./ids.ts";

export const AppId = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
export type AppId = z.infer<typeof AppId>;

export const AppCategory = z.enum(["Work", "Engineering", "Utilities"]);
export type AppCategory = z.infer<typeof AppCategory>;

export const AppIntegration = z.enum(["files", "terminals"]);
export type AppIntegration = z.infer<typeof AppIntegration>;

export const AppSharing = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("personal") }),
  z.object({
    kind: z.literal("organization"),
    name: z.string().trim().min(1).max(80),
    team: z.string().trim().min(1).max(80).optional(),
  }),
  z.object({ kind: z.literal("shared"), by: z.string().trim().min(1).max(80) }),
]);
export type AppSharing = z.infer<typeof AppSharing>;

export const BuiltInApp = z.enum(["computers", "files", "notes", "settings", "terminal"]);
export type BuiltInApp = z.infer<typeof BuiltInApp>;

export const StoreApp = z.object({
  id: BuiltInApp,
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(160),
  about: z.string().trim().min(1).max(600),
  category: AppCategory,
  integrations: AppIntegration.array().max(2),
  sharing: AppSharing,
  featured: z.boolean().optional(),
});
export type StoreApp = z.infer<typeof StoreApp>;

const BaseInstallation = z.object({
  computerId: ComputerId,
  name: z.string().trim().min(1).max(80),
  lastOpenedAt: z.iso.datetime().nullable(),
  sharing: AppSharing,
});

export const InstalledApp = z.discriminatedUnion("kind", [
  BaseInstallation.extend({ kind: z.literal("built-in"), id: BuiltInApp }),
  BaseInstallation.extend({
    kind: z.literal("folder"),
    id: AppId.refine((id) => id.startsWith("folder-")),
    path: FilePath,
  }),
]);
export type InstalledApp = z.infer<typeof InstalledApp>;

export const AppRequest = z.object({ computerId: ComputerId, appId: AppId });
export type AppRequest = z.infer<typeof AppRequest>;

export const AppFolderRequest = z.object({ computerId: ComputerId, path: FilePath });
export type AppFolderRequest = z.infer<typeof AppFolderRequest>;

export const AppRuntime = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("built-in"), id: BuiltInApp }),
  z.object({ kind: z.literal("folder"), url: MediaUrlResult.shape.url }),
]);
export type AppRuntime = z.infer<typeof AppRuntime>;

export type AppError = "invalid" | "offline" | "unavailable" | "not-found" | "invalid-folder" | "limit" | "failed";
export type AppResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: AppError };
