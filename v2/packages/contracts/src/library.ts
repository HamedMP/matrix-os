import { z } from "zod";

import { ComputerId, ProjectId, SessionId, SpaceId } from "./ids.ts";

export const LibraryIcon = z.enum([
  "letter",
  "folder",
  "rocket",
  "layers",
  "feather",
  "box",
  "code",
  "book",
  "flask",
  "globe",
  "star",
  "heart",
  "leaf",
  "laptop",
]);
export type LibraryIcon = z.infer<typeof LibraryIcon>;

export const LibraryColor = z.enum(["amber", "blue", "purple", "teal", "pink", "orange", "green", "gray"]);
export type LibraryColor = z.infer<typeof LibraryColor>;

export const ComputerIcon = z.enum(["laptop", "desktop", "server", "cloud"]);
export type ComputerIcon = z.infer<typeof ComputerIcon>;

const Name = z.string().trim().min(1).max(80);
const Path = z.string().trim().min(1).max(4096);

export const ProjectLocation = z.object({
  computerId: ComputerId,
  path: Path,
  branch: z.string().trim().min(1).max(120).nullable().default(null),
  git: z
    .object({
      kind: z.enum(["root", "worktree"]),
      baseBranch: z.string().trim().min(1).max(120).optional(),
      ahead: z.int().nonnegative().optional(),
      behind: z.int().nonnegative().optional(),
      changed: z.int().nonnegative().optional(),
    })
    .optional(),
});
export type ProjectLocation = z.infer<typeof ProjectLocation>;

const Locations = z.array(ProjectLocation).min(1).max(16);

export const Project = z.object({
  id: ProjectId,
  name: Name,
  icon: LibraryIcon,
  color: LibraryColor,
  locations: Locations,
});
export type Project = z.infer<typeof Project>;

export const SpaceStart = z.object({ computerId: ComputerId, path: Path });
export type SpaceStart = z.infer<typeof SpaceStart>;

export const Space = z.object({
  id: SpaceId,
  name: Name,
  icon: LibraryIcon,
  color: LibraryColor,
  projectIds: z.array(ProjectId).max(500),
  sessionIds: z.array(SessionId).max(500),
  startIn: SpaceStart.nullable(),
});
export type Space = z.infer<typeof Space>;

export const LibraryCommand = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("createProject"),
    id: ProjectId,
    name: Name,
    icon: LibraryIcon.default("letter"),
    color: LibraryColor.default("gray"),
    locations: Locations,
  }),
  z.object({
    type: z.literal("updateProject"),
    id: ProjectId,
    name: Name.optional(),
    icon: LibraryIcon.optional(),
    color: LibraryColor.optional(),
    locations: Locations.optional(),
  }),
  z.object({ type: z.literal("deleteProject"), id: ProjectId }),
  z.object({
    type: z.literal("createSpace"),
    id: SpaceId,
    name: Name,
    icon: LibraryIcon.default("layers"),
    color: LibraryColor.default("gray"),
    projectIds: z.array(ProjectId).max(500).default([]),
    startIn: SpaceStart.nullable().default(null),
  }),
  z.object({
    type: z.literal("updateSpace"),
    id: SpaceId,
    name: Name.optional(),
    icon: LibraryIcon.optional(),
    color: LibraryColor.optional(),
    startIn: SpaceStart.nullable().optional(),
  }),
  z.object({ type: z.literal("deleteSpace"), id: SpaceId }),
  z.object({ type: z.literal("linkProject"), spaceId: SpaceId, projectId: ProjectId }),
  z.strictObject({ type: z.literal("unlinkSession"), spaceId: SpaceId, sessionId: SessionId }),
  z.object({ type: z.literal("unlinkProject"), spaceId: SpaceId, projectId: ProjectId }),
  z.object({ type: z.literal("undoDelete") }),
  z.object({
    type: z.literal("updateComputer"),
    id: ComputerId,
    name: Name.optional(),
    icon: ComputerIcon.optional(),
    color: LibraryColor.optional(),
  }),
]);
export type LibraryCommand = z.infer<typeof LibraryCommand>;
export type LibraryCommandInput = z.input<typeof LibraryCommand>;

export const CommandError = z.enum([
  "invalid",
  "exists",
  "not-found",
  "unknown-computer",
  "unknown-project",
  "limit",
  "nothing-to-undo",
]);
export type CommandError = z.infer<typeof CommandError>;

export type CommandResult = { readonly ok: true } | { readonly ok: false; readonly error: CommandError };

export const sameLibraryName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

const randomSlug = () => crypto.randomUUID();

export const newProjectId = () => ProjectId.parse(`prj_${randomSlug()}`);
export const newSpaceId = () => SpaceId.parse(`spc_${randomSlug()}`);
