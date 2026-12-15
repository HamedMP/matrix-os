import { z } from "zod/v4";
import { MatrixComputerRuntimeSlotSchema } from "#contract-primitives";
import { HerdrNativeTerminalAddressSchema } from "#herdr-terminals";
import { STUDIO_SSH_NAME_PATTERN } from "#studio/computer-id";
import { isHomeRelativeFolderPath } from "#studio/tab-ref";

export const MAX_STUDIO_SPACES = 100;
export const MAX_STUDIO_SPACE_MEMBERS = 4000;
// Includes every existing computer identity tile color and the legacy Space palette.
const COMPUTER_IDENTITY_COLORS = ["violet", "brown", "pink", "yellow", "cyan", "lime", "fuchsia", "slate"] as const;
export const STUDIO_LEGACY_SPACE_COLORS = ["yellow", "blue", "red", "green", "cyan", "magenta"] as const;
export const StudioSpaceColorSchema = z.enum([...new Set([...COMPUTER_IDENTITY_COLORS, ...STUDIO_LEGACY_SPACE_COLORS])]);

const RuntimeComputer = z.strictObject({ kind: z.literal("runtime"), runtimeSlot: MatrixComputerRuntimeSlotSchema });
const NativeComputer = z.strictObject({ kind: z.literal("native"), deviceId: z.uuid(), sshHost: z.string().regex(STUDIO_SSH_NAME_PATTERN).nullable() });
export const StudioSpaceComputerSchema = z.discriminatedUnion("kind", [RuntimeComputer, NativeComputer]);
export type StudioSpaceComputer = z.infer<typeof StudioSpaceComputerSchema>;

export const StudioSpacePlacementSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all") }),
  z.strictObject({ kind: z.literal("computer"), computer: StudioSpaceComputerSchema }),
]);
export const StudioAbsoluteFolderPathSchema = z.string().max(1024)
  .refine((path) => path.startsWith("/") && isHomeRelativeFolderPath(path.slice(1)), "Invalid absolute folder path");
export const StudioSpaceRepoKeySchema = z.string().max(300)
  .regex(/^[a-z0-9][a-z0-9.-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/);
export const StudioNativeTerminalLaunchSchema = z.strictObject({ cwd: StudioAbsoluteFolderPathSchema, repoKey: StudioSpaceRepoKeySchema.optional() });
export type StudioNativeTerminalLaunch = z.infer<typeof StudioNativeTerminalLaunchSchema>;

export const StudioSpaceLinkedProjectSchema = z.strictObject({
  folder: z.strictObject({ computer: StudioSpaceComputerSchema, path: z.string().max(1024) }).refine(({ computer, path }) =>
    computer.kind === "runtime" ? isHomeRelativeFolderPath(path) : StudioAbsoluteFolderPathSchema.safeParse(path).success, "Invalid folder path"),
  repoKey: StudioSpaceRepoKeySchema.optional(),
});

/** An origin read from checkout metadata. The key contains no credentials or URL query. */
export function studioRepoKeyFromRemote(remote: string): string | undefined {
  const value = remote.trim();
  if (value.length > 1024) return undefined;
  const scp = /^git@([A-Za-z0-9.-]+):([A-Za-z0-9_./-]+)$/.exec(value);
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const ssh = url?.protocol === "ssh:" && (!url.username || url.username === "git");
  if (!scp && (!url || (url.protocol !== "https:" && !ssh) || url.username && !ssh || url.password || url.port || url.search || url.hash)) return undefined;
  const host = (scp?.[1] ?? url!.hostname).toLowerCase();
  const path = (scp?.[2] ?? url!.pathname.slice(1)).replace(/\.git$/, "");
  const result = StudioSpaceRepoKeySchema.safeParse(`${host}/${host === "github.com" ? path.toLowerCase() : path}`);
  return result.success ? result.data : undefined;
}

export const StudioSpaceHerdrSourceSchema = z.strictObject({
  kind: z.literal("herdr"), computer: StudioSpaceComputerSchema,
  session: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  spaceId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
});
const LegacySource = z.strictObject({ kind: z.literal("legacy"), deviceId: z.uuid(), legacyId: z.string().regex(/^us_[A-Za-z0-9]{1,40}$/) });
const Source = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("created") }), StudioSpaceHerdrSourceSchema, LegacySource]);
const Name = z.string().trim().min(1).max(120)
  // eslint-disable-next-line no-control-regex -- refuse control and bidi formatting in a visible label.
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+$/);
const Revision = z.number().int().min(1).max(2_147_483_647);
const Identity = { id: z.uuid(), baseRevision: Revision };
const Settings = {
  name: Name, color: StudioSpaceColorSchema.nullable(), placement: StudioSpacePlacementSchema,
  linkedProject: StudioSpaceLinkedProjectSchema.nullable(), pinned: z.boolean(),
};

export const StudioSpaceSchema = z.strictObject({
  id: z.uuid(), revision: Revision, ...Settings, source: Source, updatedAt: z.iso.datetime(),
});
export const StudioSpaceCreateInputSchema = z.strictObject({
  requestId: z.uuid(), name: Name, color: Settings.color.optional(), placement: Settings.placement.optional(),
  linkedProject: Settings.linkedProject.optional(),
});
export const StudioSpaceUpdateInputSchema = z.strictObject({
  ...Identity, ...z.strictObject(Settings).partial().shape,
}).refine(({ id: _id, baseRevision: _revision, ...patch }) => Object.keys(patch).length > 0, "Empty space update");
/** Limited owner-session operation on main. */
export const StudioSpacePinInputSchema = z.strictObject({ ...Identity, pinned: z.boolean() });
export type StudioSpacePinInput = z.infer<typeof StudioSpacePinInputSchema>;
export const StudioSpaceListInputSchema = z.strictObject({});
export const StudioSpaceListResultSchema = z.strictObject({ spaces: z.array(StudioSpaceSchema).max(MAX_STUDIO_SPACES) });
export const StudioSpaceDeleteInputSchema = z.strictObject(Identity);
export const StudioSpaceMapHerdrInputSchema = z.strictObject({
  source: StudioSpaceHerdrSourceSchema, name: Name, color: StudioSpaceColorSchema.optional(), pinned: z.boolean().optional(),
});

const SafeItemId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
export const StudioSpaceItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("chat"), computer: StudioSpaceComputerSchema, chatId: SafeItemId }),
  z.strictObject({ kind: z.literal("agent"), computer: StudioSpaceComputerSchema, nodeId: z.string().regex(/^[A-Za-z0-9_.:-]{1,400}$/) }),
  z.strictObject({
    kind: z.literal("terminal"), computer: RuntimeComputer, workspaceId: z.string().regex(/^tws_[a-f0-9]{32}$/),
    tabId: z.string().regex(/^tt_[a-f0-9]{32}$/), incarnation: z.string().regex(/^ti_[a-f0-9]{32}$/),
  }),
  z.strictObject({
    kind: z.literal("native-terminal"), computer: NativeComputer,
    address: HerdrNativeTerminalAddressSchema, createdAtMs: z.number().int().positive(),
  }).refine(({ computer, address }) => computer.sshHost === (address.includes("/") ? address.split("/")[0] : null), "Address is on another computer"),
]);
export const StudioSpaceSetMembershipInputSchema = z.strictObject({ ...Identity, item: StudioSpaceItemSchema, present: z.boolean() });
export const StudioSpaceMembersInputSchema = z.strictObject({ items: z.array(StudioSpaceItemSchema).max(30) });
export const StudioSpaceMembershipSchema = z.strictObject({ spaceId: z.uuid(), item: StudioSpaceItemSchema, present: z.boolean() });
export const StudioSpaceMembersResultSchema = z.strictObject({
  memberships: z.array(StudioSpaceMembershipSchema).max(30 * MAX_STUDIO_SPACES),
});
export const STUDIO_LEGACY_IMPORT_BATCH = 20;
export const StudioSpaceImportLegacyInputSchema = z.strictObject({
  source: LegacySource, name: Name, color: StudioSpaceColorSchema, placement: StudioSpacePlacementSchema,
  pinned: z.boolean().optional(), items: z.array(StudioSpaceItemSchema).max(STUDIO_LEGACY_IMPORT_BATCH).optional(),
});

export type StudioSpace = z.infer<typeof StudioSpaceSchema>;
export type StudioSpaceCreateInput = z.infer<typeof StudioSpaceCreateInputSchema>;
export type StudioSpaceUpdateInput = z.infer<typeof StudioSpaceUpdateInputSchema>;
export type StudioSpaceDeleteInput = z.infer<typeof StudioSpaceDeleteInputSchema>;
export type StudioSpaceMapHerdrInput = z.infer<typeof StudioSpaceMapHerdrInputSchema>;
export type StudioSpaceImportLegacyInput = z.infer<typeof StudioSpaceImportLegacyInputSchema>;
export type StudioSpaceItem = z.infer<typeof StudioSpaceItemSchema>;
export type StudioSpaceSetMembershipInput = z.infer<typeof StudioSpaceSetMembershipInputSchema>;
export type StudioSpaceMembership = z.infer<typeof StudioSpaceMembershipSchema>;
export type StudioSpaceIntakeRule = "repo-rule" | "herdr" | "by-hand";

export function studioSpaceComputerKey(computer: StudioSpaceComputer): string {
  return computer.kind === "runtime" ? `runtime:${computer.runtimeSlot}` : `native:${computer.deviceId}:${computer.sshHost ?? ""}`;
}

export function studioSpaceItemKey(item: StudioSpaceItem): string {
  const prefix = `${item.kind}|${studioSpaceComputerKey(item.computer)}|`;
  switch (item.kind) {
    case "chat": return prefix + item.chatId;
    case "agent": return prefix + item.nodeId;
    case "terminal": return `${prefix}${item.workspaceId}|${item.tabId}|${item.incarnation}`;
    case "native-terminal": return `${prefix}${item.address}|${item.createdAtMs}`;
  }
}

export function studioSpaceIntakeRules(space: StudioSpace): StudioSpaceIntakeRule[] {
  const rules: StudioSpaceIntakeRule[] = [];
  if (space.linkedProject) rules.push("repo-rule");
  if (space.source.kind === "herdr") rules.push("herdr");
  rules.push("by-hand");
  return rules;
}

export interface StudioSpaceIntakeFacts {
  manual?: StudioSpaceMembership;
  /** Launch folder and optional verified checkout identity, both bound to the exact terminal. */
  launch?: { item: StudioSpaceItem } & z.infer<typeof StudioSpaceLinkedProjectSchema>;
  herdr?: { item: StudioSpaceItem; source: z.infer<typeof StudioSpaceHerdrSourceSchema> };
}

export function studioSpaceMembershipProvenance(space: StudioSpace, item: StudioSpaceItem, facts: StudioSpaceIntakeFacts): StudioSpaceIntakeRule[] {
  const key = studioSpaceItemKey(item);
  const computer = studioSpaceComputerKey(item.computer);
  if (space.placement.kind === "computer" && studioSpaceComputerKey(space.placement.computer) !== computer) return [];
  const manual = facts.manual?.spaceId === space.id && studioSpaceItemKey(facts.manual.item) === key ? facts.manual.present : undefined;
  if (manual === false) return [];

  const provenance: StudioSpaceIntakeRule[] = [];
  const { launch, herdr } = facts;
  if ((item.kind === "terminal" || item.kind === "native-terminal") && launch && space.linkedProject
    && studioSpaceItemKey(launch.item) === key && studioSpaceComputerKey(launch.folder.computer) === computer) {
    const root = space.linkedProject.folder;
    const path = launch.folder.path;
    const sameFolder = studioSpaceComputerKey(root.computer) === computer
      && (root.path === "" || path === root.path || path.startsWith(root.path.endsWith("/") ? root.path : `${root.path}/`));
    const sameRepo = space.linkedProject.repoKey !== undefined && launch.repoKey === space.linkedProject.repoKey;
    if (sameFolder || sameRepo) provenance.push("repo-rule");
  }
  if (space.source.kind === "herdr" && herdr && studioSpaceItemKey(herdr.item) === key
    && studioSpaceComputerKey(space.source.computer) === computer && studioSpaceComputerKey(herdr.source.computer) === computer
    && space.source.session === herdr.source.session && space.source.spaceId === herdr.source.spaceId) provenance.push("herdr");
  if (manual === true) provenance.push("by-hand");
  return provenance;
}
