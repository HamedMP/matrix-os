import { z } from "zod/v4";
import { StudioComputerIdSchema, type StudioComputerId } from "#studio/computer-id";
import { isHomeRelativeFolderPath } from "#studio/tab-ref";

// The full ID must fit the unmodified Studio tab instance and Project ref.
export const StudioProjectIdSchema = z.string().regex(/^proj_[A-Za-z0-9_-]{1,123}$/);
export const StudioCheckoutIdSchema = z.string().regex(/^checkout_[A-Za-z0-9_-]{1,128}$/);
export type StudioProjectId = z.infer<typeof StudioProjectIdSchema>;
export type StudioCheckoutId = z.infer<typeof StudioCheckoutIdSchema>;

const CanonicalPath = z.string().min(1).max(4096).refine((path) => {
  if (/\p{Cc}/u.test(path)) return false;
  const nativePath = path.replace(/^[a-zA-Z]:[\\/]/, "/").replaceAll("\\", "/");
  return nativePath.replace(/^\//, "").split("/").every((part) => part !== "" && part !== "." && part !== "..");
}, "Invalid checkout path");
const HomeRelativePath = z.string().refine(isHomeRelativeFolderPath);
const ParentFolder = z.union([z.literal(""), CanonicalPath]);
const CloneFolderName = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);
const CheckoutLocation = z.strictObject({ computerId: StudioComputerIdSchema, path: CanonicalPath })
  .refine(({ computerId, path }) => !computerId.startsWith("computer:") || isHomeRelativeFolderPath(path));

export const StudioCheckoutRefSchema = z.strictObject({
  projectId: StudioProjectIdSchema,
  checkoutId: StudioCheckoutIdSchema,
  computerId: StudioComputerIdSchema,
});
export type StudioCheckoutRef = z.infer<typeof StudioCheckoutRefSchema>;

export const StudioResolvedProjectCheckoutSchema = StudioCheckoutRefSchema.extend({
  path: CanonicalPath,
  runtimeProjectId: z.string().regex(/^proj_[A-Za-z0-9_-]{1,128}$/).optional(),
}).refine((ref) => CheckoutLocation.safeParse({ computerId: ref.computerId, path: ref.path }).success);
export type StudioResolvedProjectCheckout = z.infer<typeof StudioResolvedProjectCheckoutSchema>;

const Divergence = z.number().int().nonnegative().nullable();
export const StudioCheckoutGitSchema = z.strictObject({
  branch: z.string().min(1).max(255).nullable(),
  ahead: Divergence,
  behind: Divergence,
  status: z.enum(["clean", "dirty", "not_git", "unavailable"]),
}).refine(({ status, branch, ahead, behind }) => {
  if (status === "not_git") return branch === null && ahead === null && behind === null;
  if (status === "unavailable") return ahead === null && behind === null;
  return (ahead === null) === (behind === null);
});
export type StudioCheckoutGit = z.infer<typeof StudioCheckoutGitSchema>;

export const StudioCheckoutSchema = StudioResolvedProjectCheckoutSchema.safeExtend({ git: StudioCheckoutGitSchema });
export type StudioCheckout = z.infer<typeof StudioCheckoutSchema>;

export const StudioCloneDestinationSchema = z.strictObject({
  parentFolder: ParentFolder,
  name: CloneFolderName,
  /** Display only. The producer resolves the saved recipe itself when cloning. */
  recipeLabel: z.string().max(200).regex(/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+$/),
});
export type StudioCloneDestination = z.infer<typeof StudioCloneDestinationSchema>;

export const StudioProjectTargetStateSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ready"),
    checkouts: z.array(StudioCheckoutRefSchema).max(1000),
    cloneDestination: StudioCloneDestinationSchema.optional(),
  }),
  z.strictObject({ status: z.enum(["loading", "offline", "unavailable", "forbidden"]) }),
  z.strictObject({ status: z.literal("auth_required"), kind: z.enum(["computer_ssh", "repository", "account"]) }),
]);
export type StudioProjectTargetState = z.infer<typeof StudioProjectTargetStateSchema>;

export const StudioProjectHomeSchema = z.strictObject({
  projectId: StudioProjectIdSchema,
  homeComputerId: StudioComputerIdSchema,
});
export type StudioProjectHome = z.infer<typeof StudioProjectHomeSchema>;

export const StudioProjectCatalogSchema = z.strictObject({
  projects: z.array(StudioProjectHomeSchema.extend({
    name: z.string().min(1).max(200).regex(/^[^\p{Cc}]+$/u),
    homeComputerId: StudioComputerIdSchema.nullable(),
  })).max(1000),
});
export type StudioProjectCatalog = z.infer<typeof StudioProjectCatalogSchema>;

export const StudioProjectSchema = StudioProjectHomeSchema.extend({
  name: z.string().min(1).max(200).regex(/^[^\p{Cc}]+$/u),
  homeComputerId: StudioComputerIdSchema.nullable(),
  homeState: z.enum(["unset", "ready", "unavailable"]),
  checkouts: z.array(StudioCheckoutSchema).max(1000),
  targets: z.array(z.strictObject({ computerId: StudioComputerIdSchema, state: StudioProjectTargetStateSchema })).max(85),
}).refine(({ projectId, homeComputerId, homeState, checkouts, targets }) => {
  return (homeComputerId === null) === (homeState === "unset")
    && checkouts.every((checkout) => checkout.projectId === projectId)
    && targets.every(({ computerId, state }) => state.status !== "ready"
      || (state.checkouts.every((checkout) => checkout.projectId === projectId && checkout.computerId === computerId)
        && (!state.cloneDestination || !computerId.startsWith("computer:")
          || isHomeRelativeFolderPath(state.cloneDestination.parentFolder))));
});
export type StudioProject = z.infer<typeof StudioProjectSchema>;

export const StudioHostedProjectCheckoutResponseSchema = z.strictObject({ project: StudioProjectSchema }).refine(({ project }) => {
  const [checkout] = project.checkouts;
  const [target] = project.targets;
  return project.homeState === "unset"
    && project.checkouts.length === 1 && project.targets.length === 1 && checkout !== undefined && target !== undefined
    && checkout.computerId.startsWith("computer:") && checkout.runtimeProjectId === project.projectId
    && target.computerId === checkout.computerId && target.state.status === "ready"
    && target.state.cloneDestination === undefined
    && target.state.checkouts.length === 1 && target.state.checkouts[0]?.checkoutId === checkout.checkoutId;
});

/** Use this path only with the verified binding for the Project's runtime. Send the expected target on GET. */
export function studioHostedProjectCheckoutPath(projectId: StudioProjectId): string {
  return `/api/projects/${StudioProjectIdSchema.parse(projectId)}/studio-checkout`;
}

/** Use the producer's canonical resolve receipt. The host checks its binding lifetime before accepting an open. */
export function matchStudioProjectCheckout(
  computerId: StudioComputerId,
  resolved: StudioResolvedProjectCheckout,
  project: StudioProject,
): StudioCheckout | null {
  if (resolved.computerId !== computerId || project.projectId !== resolved.projectId) return null;
  const targets = project.targets.filter((target) => target.computerId === computerId);
  const target = targets[0]?.state;
  if (targets.length !== 1 || target?.status !== "ready") return null;

  const matches = (ref: StudioCheckoutRef) => ref.projectId === resolved.projectId
    && ref.checkoutId === resolved.checkoutId && ref.computerId === computerId;
  if (target.checkouts.filter(matches).length !== 1) return null;
  const checkouts = project.checkouts.filter(matches);
  const checkout = checkouts[0];
  return checkouts.length === 1 && checkout?.path === resolved.path && checkout.runtimeProjectId === resolved.runtimeProjectId
    ? checkout : null;
}

export const StudioCloneAttemptSchema = z.strictObject({
  projectId: StudioProjectIdSchema,
  computerId: StudioComputerIdSchema,
  clientRequestId: z.string().regex(/^req_[A-Za-z0-9_-]{1,128}$/),
});
export type StudioCloneAttempt = z.infer<typeof StudioCloneAttemptSchema>;
export const StudioCloneHereInputSchema = StudioCloneAttemptSchema.extend({
  parentFolder: ParentFolder,
  name: CloneFolderName,
}).refine(({ computerId, parentFolder }) => !computerId.startsWith("computer:") || HomeRelativePath.safeParse(parentFolder).success);
export type StudioCloneHereInput = z.infer<typeof StudioCloneHereInputSchema>;

export const StudioCloneFailureCodeSchema = z.enum([
  "wrong_target", "forbidden", "offline", "computer_ssh_auth_required", "repository_auth_required",
  "unsupported_recipe", "invalid_destination", "folder_conflict", "request_conflict", "clone_failed", "cancelled",
]);
export type StudioCloneFailureCode = z.infer<typeof StudioCloneFailureCodeSchema>;

const Pending = StudioCloneAttemptSchema.extend({
  status: z.literal("pending"),
  progressPercent: z.number().int().min(0).max(100).optional(),
});
const Confirmed = StudioCloneAttemptSchema.extend({
  status: z.literal("confirmed"),
  checkout: StudioCheckoutSchema,
}).refine(({ projectId, computerId, checkout }) => checkout.projectId === projectId && checkout.computerId === computerId);
const Failed = StudioCloneAttemptSchema.extend({ status: z.literal("failed"), code: StudioCloneFailureCodeSchema });
export const StudioCloneResultSchema = z.discriminatedUnion("status", [Pending, Confirmed, Failed]);
export type StudioCloneResult = z.infer<typeof StudioCloneResultSchema>;

export const StudioCloneReadResultSchema = z.discriminatedUnion("status", [
  Pending, Confirmed, Failed, StudioCloneAttemptSchema.extend({ status: z.literal("not_found") }),
]);
export type StudioCloneReadResult = z.infer<typeof StudioCloneReadResultSchema>;

export function parseStudioCloneReadResult(expected: StudioCloneAttempt, payload: unknown): StudioCloneReadResult | null {
  const result = StudioCloneReadResultSchema.safeParse(payload);
  if (!result.success) return null;
  const { projectId, computerId, clientRequestId } = result.data;
  if (projectId !== expected.projectId || computerId !== expected.computerId || clientRequestId !== expected.clientRequestId) return null;
  return result.data;
}

export const StudioResolveProjectCheckoutInputSchema = CheckoutLocation;
export type StudioResolveProjectCheckoutInput = z.infer<typeof StudioResolveProjectCheckoutInputSchema>;

export const StudioProjectCheckoutErrorCodeSchema = z.enum([
  "not_found", "wrong_target", "forbidden", "unavailable", "invalid_destination", "capacity", "request_conflict",
]);
export type StudioProjectCheckoutErrorCode = z.infer<typeof StudioProjectCheckoutErrorCodeSchema>;

/** Hosts normalize rejected calls to these safe codes, including IPC and HTTP transport failures. */
export class StudioProjectCheckoutError extends Error {
  readonly code: StudioProjectCheckoutErrorCode;

  constructor(code: StudioProjectCheckoutErrorCode) {
    super(code);
    this.name = "StudioProjectCheckoutError";
    this.code = code;
  }
}

/** A host scopes this port to the owner and validates the requested computer against its captured binding. */
export interface StudioProjectCheckoutPort {
  readProject(projectId: StudioProjectId, signal?: AbortSignal): Promise<StudioProject>;
  resolveProjectCheckout(input: StudioResolveProjectCheckoutInput, signal?: AbortSignal): Promise<StudioResolvedProjectCheckout>;
  recordCheckoutOpened(ref: StudioCheckoutRef, signal?: AbortSignal): Promise<StudioProjectHome>;
  cloneHere(input: StudioCloneHereInput, signal?: AbortSignal): Promise<StudioCloneResult>;
  getCloneHere(attempt: StudioCloneAttempt, signal?: AbortSignal): Promise<StudioCloneReadResult>;
}
