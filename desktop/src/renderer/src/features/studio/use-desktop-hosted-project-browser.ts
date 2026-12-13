import { useLayoutEffect, useMemo, useState } from "react";
import { z } from "zod/v4";
import { CHAT_EXPECTED_TARGET_HEADER, ChatDefaultsWriteTargetSchema, encodeChatExpectedTargetHeader, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import {
  matchStudioProjectCheckout, parseStudioListFoldersResult, StudioFolderBrowserErrorCodeSchema, StudioFolderPathSchema,
  StudioHostedProjectCheckoutResponseSchema, StudioListFoldersRequestSchema, StudioProjectCheckoutError, StudioProjectIdSchema,
  studioComputerIdForSlot, studioHostedProjectCheckoutPath, type StudioCheckoutRef,
} from "@matrix-os/contracts/studio";
import type { StudioFolderBrowserBinding, StudioProjectPageCatalog } from "@matrix-os/ui/studio";
import { AppError } from "../../../../shared/app-error";
import { useConnection } from "../../stores/connection";
import { retireHostedProjectReceipts } from "./desktop-project-occurrences";
import { captureStudioRuntime } from "./studio-terminal-launch";

const Identity = z.object({ runtime: z.object({
  machineId: ChatDefaultsWriteTargetSchema.shape.machineId, runtimeSlot: MatrixComputerRuntimeSlotSchema,
}) });
const FolderRegistration = z.strictObject({
  path: StudioFolderPathSchema, projectId: StudioProjectIdSchema, projectSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
});
const FolderLocation = z.strictObject({ path: StudioFolderPathSchema });
const READ = { timeoutMs: 10_000, maxBytes: 512 * 1024, cache: "no-store" } as const;
const unavailable = { status: "error", code: "unavailable" } as const;
const changed = { status: "error", code: "target_changed" } as const;

function targetRefused(error: unknown) {
  return error instanceof AppError && (error.detail === "target_changed" || (error.httpStatus === 409 && !error.detail));
}

function refusal(error: unknown) {
  if (!(error instanceof AppError)) return unavailable;
  const code = StudioFolderBrowserErrorCodeSchema.safeParse(error.detail).data;
  if (code) return { status: "error" as const, code };
  if (error.category === "notFound") return { status: "error", code: "not_found" } as const;
  if (error.category === "unauthorized") return { status: "error", code: "forbidden" } as const;
  if (error.category === "offline" || error.category === "timeout") return { status: "error" as const, code: error.category };
  return unavailable;
}

export type AcceptHostedProject = (input: {
  title: string; checkout: StudioCheckoutRef; authorityKey: string; authorityCurrent(): boolean;
}) => boolean;

function createHostedBrowser({ binding, machineId, ownerId, runtimeSlot, lifetime, onRetired, accept }: {
  binding: NonNullable<ReturnType<typeof captureStudioRuntime>>; machineId: string; ownerId: string; runtimeSlot: string;
  lifetime: AbortController; onRetired(): void; accept: AcceptHostedProject;
}) {
  const computerId = studioComputerIdForSlot(runtimeSlot);
  const key = JSON.stringify([ownerId, machineId, runtimeSlot]);
  const { signal } = lifetime;
  const { client } = binding;
  const headers = { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader({ ownerId, machineId, runtimeSlot }) };
  const current = () => !signal.aborted && binding.current();
  const retire = () => {
    if (!current()) return;
    lifetime.abort();
    retireHostedProjectReceipts(null);
    onRetired();
  };

  async function verify(observer: AbortSignal) {
    observer.throwIfAborted();
    if (!current()) throw new StudioProjectCheckoutError("wrong_target");
    const reply = await client.get<unknown>("/api/system/info", { ...READ, maxBytes: 64 * 1024, signal: observer });
    observer.throwIfAborted();
    if (!current()) throw new StudioProjectCheckoutError("wrong_target");
    const observed = Identity.parse(reply).runtime;
    if (observed.machineId !== machineId || observed.runtimeSlot !== runtimeSlot) {
      retire();
      throw new StudioProjectCheckoutError("wrong_target");
    }
  }

  async function request(path: string, observer?: AbortSignal, body?: { path: string }) {
    const scoped = observer ? AbortSignal.any([signal, observer]) : signal;
    const options = { ...READ, headers, signal: scoped };
    try {
      await verify(scoped);
      if (!current() || scoped.aborted) throw new StudioProjectCheckoutError("wrong_target");
      const reply = body ? await client.post<unknown>(path, body, options) : await client.get<unknown>(path, options);
      await verify(scoped);
      return reply;
    } catch (error: unknown) {
      if (!scoped.aborted && targetRefused(error)) retire();
      throw error;
    }
  }

  const catalog: StudioProjectPageCatalog = { key, signal, computerId, async readProject(projectId, observer) {
    const reply = await request(studioHostedProjectCheckoutPath(projectId), observer);
    const { project } = StudioHostedProjectCheckoutResponseSchema.parse(reply);
    if (project.projectId !== projectId || project.checkouts[0]?.computerId !== computerId) {
      throw new StudioProjectCheckoutError("wrong_target");
    }
    return project;
  } };

  const browser: StudioFolderBrowserBinding = { key, signal,
    async listFolders(input, observer) {
      if (observer?.aborted || !current() || input.computerId !== computerId) return changed;
      if (!StudioListFoldersRequestSchema.safeParse(input).success) return { status: "error", code: "invalid_request" };
      const query = new URLSearchParams({ view: "folders", computerId, path: input.path });
      if (input.includeHidden) query.set("includeHidden", "true");
      if (input.cursor) query.set("cursor", input.cursor);
      try {
        return parseStudioListFoldersResult(input, await request(`/api/files/list?${query}`, observer)) ?? unavailable;
      } catch (error: unknown) {
        return observer?.aborted || !current() ? changed : refusal(error);
      }
    },
    async openProject(path, observer) {
      if (!path || !StudioFolderPathSchema.safeParse(path).success) return { status: "error", code: "invalid_path" };
      try {
        const registered = FolderRegistration.parse(await request("/api/projects/folder-open", observer, { path }));
        if (registered.path !== path) return changed;
        const query = new URLSearchParams({ projectId: registered.projectId });
        const location = FolderLocation.parse(await request(`/api/projects/${registered.projectSlug}/files-location?${query}`, observer));
        if (location.path !== path) return changed;
        const project = await catalog.readProject(registered.projectId, observer);
        const checkout = project.checkouts[0];
        if (!current() || observer.aborted || !checkout || checkout.path !== path || checkout.runtimeProjectId !== registered.projectId
          || !matchStudioProjectCheckout(computerId, checkout, project)) return changed;
        const { projectId, checkoutId } = checkout;
        return accept({ title: project.name, checkout: { projectId, computerId, checkoutId }, authorityKey: key,
          authorityCurrent: binding.current })
          ? { status: "opened" } : changed;
      } catch (error: unknown) {
        return observer.aborted || !current() ? changed : refusal(error);
      }
    },
  };
  return { computerId, browser, catalog, current };
}

export function useDesktopHostedProjectBrowser(accept: AcceptHostedProject) {
  const api = useConnection((state) => state.api);
  const account = useConnection((state) => state.userId);
  const slot = useConnection((state) => state.runtimeSlot);
  const generation = useConnection((state) => state.authGeneration);
  const platformHost = useConnection((state) => state.platformHost);
  const signedIn = useConnection((state) => state.status === "signed-in");
  const [revision, advance] = useState(0);
  const [selection, select] = useState<ReturnType<typeof createHostedBrowser> | null>(null);

  const source = useMemo(() => signedIn && api && account && platformHost && slot ? { account, slot } : null,
    [signedIn, api, account, platformHost, slot, generation]);
  useLayoutEffect(() => {
    if (!source) return;
    const binding = captureStudioRuntime(`computer:${source.slot}`);
    if (!binding?.current()) return;
    const lifetime = new AbortController();
    void binding.client.get<unknown>("/api/system/info", { ...READ, maxBytes: 64 * 1024, signal: lifetime.signal }).then((reply) => {
      if (lifetime.signal.aborted || !binding.current()) return;
      const identity = Identity.parse(reply).runtime;
      if (identity.runtimeSlot !== source.slot) return;
      const hosted = createHostedBrowser({ binding, machineId: identity.machineId, ownerId: source.account, runtimeSlot: source.slot,
        lifetime, onRetired: () => advance((value) => value + 1), accept });
      retireHostedProjectReceipts(hosted.catalog.key);
      select(hosted);
    }).catch((error: unknown) => {
      if (!lifetime.signal.aborted && binding.current()) {
        console.warn("[studio-folders] Runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
      }
    });
    return () => lifetime.abort();
  }, [source, revision, accept]);

  return signedIn && selection?.current() ? selection : null;
}
