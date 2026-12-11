import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import {
  StudioCheckoutRefSchema,
  StudioCheckoutSchema,
  StudioCloneAttemptSchema,
  StudioCloneHereInputSchema,
  StudioCloneResultSchema,
  StudioComputerIdSchema,
  StudioProjectCheckoutError,
  StudioProjectIdSchema,
  StudioResolveProjectCheckoutInputSchema,
  StudioResolvedProjectCheckoutSchema,
  type StudioCheckoutGit,
  type StudioCheckoutRef,
  type StudioCloneAttempt,
  type StudioCloneFailureCode,
  type StudioCloneHereInput,
  type StudioCloneReadResult,
  type StudioCloneResult,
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
  attempts: z.array(StoredAttempt).max(MAX_CLONES),
});
type Settings = z.infer<typeof Settings>;
type StoredCheckout = z.infer<typeof StoredCheckout>;
type StoredAttempt = z.infer<typeof StoredAttempt>;
type VerifiedDestination = z.infer<typeof VerifiedDestination>;
type Confirmed = Extract<StudioCloneResult, { status: "confirmed" }>;

function publicCheckout(checkout: StoredCheckout) {
  const { projectId, checkoutId, computerId, path } = checkout;
  return { projectId, checkoutId, computerId, path };
}

function requireNativeComputer(computerId: string): void {
  if (computerId !== "local" && !computerId.startsWith("ssh:")) throw new StudioProjectCheckoutError("wrong_target");
}

function sameAttempt(a: StudioCloneAttempt, b: StudioCloneAttempt): boolean {
  return a.projectId === b.projectId && a.computerId === b.computerId && a.clientRequestId === b.clientRequestId;
}

function sameDestination(a: VerifiedDestination, b: VerifiedDestination): boolean {
  return a.authorityId === b.authorityId && a.bindingId === b.bindingId && a.path === b.path && a.recipeKey === b.recipeKey;
}

function requireProject(state: Settings, projectId: string) {
  const project = state.projects.find((item) => item.projectId === projectId);
  if (!project) throw new StudioProjectCheckoutError("not_found");
  return project;
}

function requireAttempt(state: Settings, key: StudioCloneAttempt, destination: VerifiedDestination): StoredAttempt {
  const attempt = state.attempts.find(({ intent }) => intent.clientRequestId === key.clientRequestId);
  if (!attempt) throw new StudioProjectCheckoutError("not_found");
  if (!sameAttempt(attempt.intent, key) || !sameDestination(attempt.destination, destination)) {
    throw new StudioProjectCheckoutError("wrong_target");
  }
  return attempt;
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

  async function lookupClone(key: StudioCloneAttempt, verified: Pick<VerifiedDestination, "authorityId" | "bindingId">) {
    requireNativeComputer(key.computerId);
    const state = await load();
    const attempt = state.attempts.find((entry) => entry.intent.clientRequestId === key.clientRequestId);
    if (attempt && (!sameAttempt(attempt.intent, key) || attempt.destination.authorityId !== verified.authorityId
      || attempt.destination.bindingId !== verified.bindingId)) {
      throw new StudioProjectCheckoutError("wrong_target");
    }
    return attempt;
  }

  return {
    async listOpenedProjects() {
      const state = await load();
      return { projects: state.projects.flatMap(({ projectId, name, home }) =>
        home ? [{ projectId, name, homeComputerId: home.computerId }] : []) };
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
      requireNativeComputer(computerId);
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

    reserveClone(raw: StudioCloneHereInput, verified: VerifiedDestination, executorId?: string) {
      const intent = StudioCloneHereInputSchema.parse(raw);
      requireNativeComputer(intent.computerId);
      const destination = VerifiedDestination.parse(verified);
      StudioResolveProjectCheckoutInputSchema.parse({ computerId: intent.computerId, path: destination.path });
      const { projectId, computerId, clientRequestId, parentFolder, name } = intent;
      return write((state) => {
        const previous = state.attempts.find((entry) => entry.intent.clientRequestId === clientRequestId);
        if (previous) {
          if (!sameAttempt(previous.intent, intent) || previous.intent.parentFolder !== parentFolder || previous.intent.name !== name
            || !sameDestination(previous.destination, destination)) throw new StudioProjectCheckoutError("request_conflict");
          return { dispatch: false, result: previous.result };
        }
        const project = requireProject(state, projectId);
        if (!project.recipeKey || project.recipeKey !== destination.recipeKey) throw new StudioProjectCheckoutError("wrong_target");
        if (state.attempts.length >= MAX_CLONES) throw new StudioProjectCheckoutError("capacity");
        const result = { projectId, computerId, clientRequestId, status: "pending" as const };
        state.attempts.push({ intent, destination, result, executorId });
        return { dispatch: true, result };
      });
    },

    async readClone(raw: StudioCloneAttempt, verified: Pick<VerifiedDestination, "authorityId" | "bindingId">): Promise<StudioCloneReadResult> {
      const key = StudioCloneAttemptSchema.parse(raw);
      const attempt = await lookupClone(key, verified);
      return attempt?.result ?? { ...key, status: "not_found" };
    },

    async pendingCloneDestination(key: StudioCloneAttempt, verified: Pick<VerifiedDestination, "authorityId" | "bindingId">) {
      const attempt = await lookupClone(key, verified);
      return attempt?.result.status === "pending" ? { ...attempt.destination, executorId: attempt.executorId } : null;
    },

    confirmClone(raw: StudioCloneAttempt, verified: VerifiedDestination, git: StudioCheckoutGit,
      checkoutIdentity?: string, verify?: () => Promise<void>,
    ): Promise<Confirmed> {
      const key = StudioCloneAttemptSchema.parse(raw);
      const destination = VerifiedDestination.parse(verified);
      return write((state) => {
        const attempt = requireAttempt(state, key, destination);
        if (attempt.result.status === "confirmed") return attempt.result;
        if (attempt.result.status !== "pending") throw new StudioProjectCheckoutError("request_conflict");
        const project = requireProject(state, key.projectId);
        const existing = state.projects.flatMap((item) => item.checkouts)
          .find((item) => item.computerId === key.computerId && item.authorityId === destination.authorityId && item.path === destination.path);
        if (existing) throw new StudioProjectCheckoutError("request_conflict");
        if (project.checkouts.length >= MAX_PROJECTS) throw new StudioProjectCheckoutError("capacity");
        const checkout = StudioCheckoutSchema.parse({
          projectId: key.projectId, computerId: key.computerId, checkoutId: `checkout_${randomUUID()}`, path: destination.path, git,
        });
        const { projectId, checkoutId, computerId, path } = checkout;
        project.checkouts.push({ projectId, checkoutId, computerId, path, authorityId: destination.authorityId, checkoutIdentity });
        const confirmed: Confirmed = { ...key, status: "confirmed", checkout };
        attempt.result = confirmed;
        return confirmed;
      }, verify);
    },

    failClone(raw: StudioCloneAttempt, verified: VerifiedDestination, code: StudioCloneFailureCode) {
      const key = StudioCloneAttemptSchema.parse(raw);
      const destination = VerifiedDestination.parse(verified);
      return write((state) => {
        const attempt = requireAttempt(state, key, destination);
        if (attempt.result.status === "pending") attempt.result = { ...key, status: "failed", code };
        return attempt.result;
      });
    },
  };
}
