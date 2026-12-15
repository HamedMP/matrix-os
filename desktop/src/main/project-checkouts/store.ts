import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import {
  StudioCheckoutRefSchema,
  StudioCloneHereInputSchema,
  StudioCloneResultSchema,
  StudioComputerIdSchema,
  StudioProjectCheckoutError,
  StudioProjectIdSchema,
  StudioResolveProjectCheckoutInputSchema,
  StudioResolvedProjectCheckoutSchema,
  type StudioCheckoutRef,
} from "@matrix-os/contracts/studio";

const MAX_PROJECTS = 1000;
const MAX_CLONES = 2000;
const MAX_PENDING_WRITES = 64;
const MAX_SETTINGS_BYTES = 16 * 1024 * 1024;
const VerificationId = z.string().min(1).max(256);
const CheckoutAuthority = z.strictObject({ computerId: StudioComputerIdSchema, authorityId: VerificationId });
const Name = z.string().min(1).max(200).regex(/^[^\p{Cc}]+$/u);
const StoredCheckout = StudioResolvedProjectCheckoutSchema.safeExtend({
  authorityId: VerificationId,
  worktreeFamily: VerificationId.optional(),
  checkoutIdentity: VerificationId.optional(),
});
const StoredProject = z.strictObject({
  projectId: StudioProjectIdSchema,
  name: Name,
  recipeKey: VerificationId.optional(),
  home: CheckoutAuthority.nullable(),
  checkouts: z.array(StoredCheckout).max(MAX_PROJECTS),
});
const VerifiedDestination = z.strictObject({
  authorityId: VerificationId,
  bindingId: VerificationId,
  recipeKey: VerificationId,
  path: z.string().min(1).max(4096),
});
const StoredAttempt = z.strictObject({
  intent: StudioCloneHereInputSchema,
  destination: VerifiedDestination,
  result: StudioCloneResultSchema,
  executorId: VerificationId.optional(),
});
const Settings = z.strictObject({
  version: z.literal(1),
  projects: z.array(StoredProject).max(MAX_PROJECTS),
  // Keep the existing profile shape and retain prior Clone receipts verbatim.
  attempts: z.array(StoredAttempt).max(MAX_CLONES),
});
type Settings = z.infer<typeof Settings>;
type StoredCheckout = z.infer<typeof StoredCheckout>;
function publicCheckout(checkout: StoredCheckout) {
  const { projectId, checkoutId, computerId, path } = checkout;
  return { projectId, checkoutId, computerId, path };
}

function requireProject(state: Settings, projectId: string) {
  const project = state.projects.find((item) => item.projectId === projectId);
  if (!project) throw new StudioProjectCheckoutError("not_found");
  return project;
}

/**
 * The installation owner's Project settings. Electron main owns one instance per active profile.
 * The caller resolves the verified machine and path before passing facts to the writer.
 */
export function createNativeProjectCheckoutStore({ directory, profileId }: { directory: string; profileId: string }) {
  const file = join(directory, `studio-projects-${z.uuid().parse(profileId)}.json`);
  let writing: Promise<unknown> = Promise.resolve();
  let pendingWrites = 0;

  async function load(): Promise<Settings> {
    try {
      const handle = await open(file, "r");
      try {
        if ((await handle.stat()).size > MAX_SETTINGS_BYTES) throw new StudioProjectCheckoutError("capacity");
        return Settings.parse(JSON.parse(await handle.readFile("utf8")));
      } finally {
        await handle.close();
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, projects: [], attempts: [] };
      if (error instanceof StudioProjectCheckoutError) throw error;
      console.warn("[studio-projects] Settings unavailable", error instanceof Error ? error.name : "UnknownError");
      throw new StudioProjectCheckoutError("unavailable");
    }
  }

  async function save(state: Settings, verify?: () => Promise<void>) {
    const data = JSON.stringify(Settings.parse(state));
    if (Buffer.byteLength(data) > MAX_SETTINGS_BYTES) throw new StudioProjectCheckoutError("capacity");
    const temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const handle = await open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
      await verify?.();
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  function write<T>(mutate: (state: Settings) => T, verify?: () => Promise<void>): Promise<T> {
    if (pendingWrites >= MAX_PENDING_WRITES) return Promise.reject(new StudioProjectCheckoutError("capacity"));
    pendingWrites++;
    const result = writing.then(async () => {
      const state = await load();
      const changed = mutate(state);
      try {
        await save(state, verify);
      } catch (error: unknown) {
        if (error instanceof StudioProjectCheckoutError) throw error;
        console.warn("[studio-projects] Settings write failed", error instanceof Error ? error.name : "UnknownError");
        throw new StudioProjectCheckoutError("unavailable");
      }
      return changed;
    }).finally(() => { pendingWrites--; });
    writing = result.catch((error: unknown) => {
      if (!(error instanceof StudioProjectCheckoutError)) {
        console.warn("[studio-projects] Update failed", error instanceof Error ? error.name : "UnknownError");
      }
    });
    return result;
  }

  return {
    async listOpenedProjects() {
      const state = await load();
      return { projects: state.projects.flatMap(({ projectId, name, home }) =>
        home?.computerId === "local" && home.authorityId === profileId ? [{ projectId, name, homeComputerId: home.computerId }] : []) };
    },

    async readProject(projectId: string) {
      const state = await load();
      return state.projects.find((project) => project.projectId === projectId) ?? null;
    },

    register(location: {
      computerId: string; authorityId: string; path: string; name: string;
      worktreeFamily?: string; recipeKey?: string; checkoutIdentity?: string;
    }, verify?: () => Promise<void>) {
      const { computerId, path } = StudioResolveProjectCheckoutInputSchema.parse({ computerId: location.computerId, path: location.path });
      if (computerId !== "local" || location.authorityId !== profileId) throw new StudioProjectCheckoutError("wrong_target");
      const sameComputer = (entry: StoredCheckout) => entry.computerId === computerId && entry.authorityId === location.authorityId;
      return write((state) => {
        const existing = state.projects.flatMap((project) => project.checkouts)
          .find((entry) => sameComputer(entry) && entry.path === path);
        if (existing) {
          if (existing.checkoutIdentity && existing.checkoutIdentity !== location.checkoutIdentity) {
            throw new StudioProjectCheckoutError("wrong_target");
          }
          existing.checkoutIdentity ??= location.checkoutIdentity;
          return publicCheckout(existing);
        }
        const relatives = location.worktreeFamily
          ? state.projects.filter((project) => project.checkouts.some((entry) => sameComputer(entry) && entry.worktreeFamily === location.worktreeFamily))
          : [];
        if (relatives.length > 1) throw new StudioProjectCheckoutError("request_conflict");
        let project = relatives[0];
        if (!project) {
          if (state.projects.length >= MAX_PROJECTS) throw new StudioProjectCheckoutError("capacity");
          project = { projectId: `proj_${randomUUID()}`, name: Name.parse(location.name), recipeKey: location.recipeKey, home: null, checkouts: [] };
          state.projects.push(project);
        }
        if (project.checkouts.length >= MAX_PROJECTS) throw new StudioProjectCheckoutError("capacity");
        const checkout: StoredCheckout = {
          projectId: project.projectId, computerId, path, authorityId: location.authorityId,
          checkoutId: `checkout_${randomUUID()}`, worktreeFamily: location.worktreeFamily, checkoutIdentity: location.checkoutIdentity,
        };
        project.checkouts.push(checkout);
        return publicCheckout(checkout);
      }, verify);
    },

    recordOpened(ref: StudioCheckoutRef, authorityId: string, checkoutIdentity?: string, verify?: () => Promise<void>) {
      const { projectId, checkoutId, computerId } = StudioCheckoutRefSchema.parse({
        projectId: ref.projectId, checkoutId: ref.checkoutId, computerId: ref.computerId,
      });
      return write((state) => {
        const project = requireProject(state, projectId);
        const checkout = project.checkouts.find((item) => item.checkoutId === checkoutId);
        if (!checkout || checkout.computerId !== computerId || checkout.authorityId !== authorityId
          || (checkout.checkoutIdentity && checkout.checkoutIdentity !== checkoutIdentity)) {
          throw new StudioProjectCheckoutError("wrong_target");
        }
        project.home ??= { computerId, authorityId };
        return { projectId, homeComputerId: project.home.computerId };
      }, verify);
    },

  };
}
