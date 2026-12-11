import { useEffect, useMemo, useState } from "react";
import { z } from "zod/v4";
import { createGatewayFolderBrowser } from "@matrix-os/client";
import { CHAT_EXPECTED_TARGET_HEADER, ChatDefaultsWriteTargetSchema, encodeChatExpectedTargetHeader, MatrixComputerRuntimeSlotSchema } from "@matrix-os/contracts";
import {
  matchStudioProjectCheckout, studioComputerIdForSlot, studioHostedProjectCheckoutPath,
  StudioFolderBrowserErrorCodeSchema, StudioHostedProjectCheckoutResponseSchema, StudioProjectCheckoutError,
  type StudioComputerId,
} from "@matrix-os/contracts/studio";
import type { StudioFolderBrowserBinding, StudioProjectPageCatalog } from "@matrix-os/ui/studio";
import { AppError } from "./errors";
import { useConnection } from "../stores/connection";

const RuntimeIdentity = z.object({ runtime: z.object({ machineId: ChatDefaultsWriteTargetSchema.shape.machineId, runtimeSlot: MatrixComputerRuntimeSlotSchema }) });
const READ_OPTIONS = { maxBytes: 512 * 1024, timeoutMs: 10_000 };

export interface DesktopHostedFolderBrowser {
  computerId: StudioComputerId;
  browser: StudioFolderBrowserBinding;
  catalog: StudioProjectPageCatalog;
  current(): boolean;
}

interface HostedActions {
  openProject(project: { computerId: StudioComputerId; projectId: string; title: string }): boolean;
}

/** Use the current Main-authorized runtime, even if Studio's sidebar is browsing another computer. */
export function useDesktopHostedFolderBrowser(enabled: boolean, actions: HostedActions): DesktopHostedFolderBrowser | null {
  const api = useConnection((state) => state.api);
  const status = useConnection((state) => state.status);
  const ownerId = useConnection((state) => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const [authority, setAuthority] = useState<{
    api: NonNullable<typeof api>; ownerId: string; runtimeSlot: string; authGeneration: number;
    machineId: string; signal: AbortSignal;
  }>();

  useEffect(() => {
    if (!enabled || status !== "signed-in" || !api || !ownerId || !runtimeSlot) return;
    const lifetime = new AbortController();
    const identity = { api, ownerId, runtimeSlot, authGeneration, signal: lifetime.signal };
    const client = api.forSession({ runtimeSlot, authGeneration });
    void client.get<unknown>("/api/system/info", { ...READ_OPTIONS, maxBytes: 64 * 1024, cache: "no-store", signal: lifetime.signal }).then((reply) => {
      const observed = RuntimeIdentity.safeParse(reply);
      if (!lifetime.signal.aborted && observed.success && observed.data.runtime.runtimeSlot === runtimeSlot) {
        setAuthority({ ...identity, machineId: observed.data.runtime.machineId });
      }
    }).catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.warn("[studio-folders] Matrix runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => lifetime.abort();
  }, [enabled, status, api, ownerId, runtimeSlot, authGeneration]);

  return useMemo(() => {
    if (!enabled || status !== "signed-in" || !authority || authority.api !== api || authority.ownerId !== ownerId
      || authority.runtimeSlot !== runtimeSlot || authority.authGeneration !== authGeneration || authority.signal.aborted) return null;
    const { machineId, signal } = authority;
    const target = { ownerId, machineId, runtimeSlot };
    const computerId = studioComputerIdForSlot(runtimeSlot);
    const key = JSON.stringify([ownerId, machineId, runtimeSlot, authGeneration]);
    const current = () => {
      const connection = useConnection.getState();
      return !signal.aborted && connection.status === "signed-in" && connection.api === api && connection.userId === ownerId
        && connection.runtimeSlot === runtimeSlot && connection.authGeneration === authGeneration;
    };
    const client = api.forSession({ runtimeSlot, authGeneration });
    const headers = { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) };
    const browser = createGatewayFolderBrowser({
      target: { ...target, computerId }, isCurrent: current,
      async request(path, request) {
        if (!current() || request.signal.aborted) return null;
        const options = { ...READ_OPTIONS, headers, signal: AbortSignal.any([signal, request.signal]) };
        try {
          const value = request.method === "GET"
            ? await client.get<unknown>(path, { ...options, cache: "no-store", retainSessionOnReadDenial: true })
            : await client.post<unknown>(path, request.body, options);
          return current() && !request.signal.aborted ? Response.json(value) : null;
        } catch (error: unknown) {
          if (!current() || request.signal.aborted) return null;
          if (!(error instanceof AppError)) throw error;
          const code = StudioFolderBrowserErrorCodeSchema.safeParse(error.detail);
          const failure = code.success ? code.data : error.category === "timeout" ? "timeout" : error.category === "offline" ? "offline" : undefined;
          const status = error.httpStatus && error.httpStatus >= 400 && error.httpStatus <= 599 ? error.httpStatus : 503;
          return Response.json(failure ? { status: "error", code: failure } : {}, { status });
        }
      },
    });
    const catalog: StudioProjectPageCatalog = { key, signal, computerId, async readProject(projectId, observer) {
      if (!current() || observer?.aborted) throw new StudioProjectCheckoutError("wrong_target");
      const observed = observer ? AbortSignal.any([signal, observer]) : signal;
      const wire = await client.get<unknown>(studioHostedProjectCheckoutPath(projectId), {
        ...READ_OPTIONS, headers, signal: observed, cache: "no-store", retainSessionOnReadDenial: true,
      });
      if (!current() || observed.aborted) throw new StudioProjectCheckoutError("wrong_target");
      const { project } = StudioHostedProjectCheckoutResponseSchema.parse(wire);
      if (project.projectId !== projectId || project.checkouts[0]?.computerId !== computerId) {
        throw new StudioProjectCheckoutError("wrong_target");
      }
      return project;
    } };

    return { computerId, catalog, current, browser: {
      key, signal,
      listFolders: browser.listFolders,
      createFolderFor: (parent) => parent === "" ? null : async (input, observer) => {
        if (input.computerId !== computerId || input.parentFolder !== parent) return { ok: false, code: "target_changed" };
        const result = await browser.mkdir({ computerId, path: parent, name: input.name, requestId: input.requestId }, observer);
        return result.status === "ok" ? { ok: true, folder: result.path } : { ok: false, code: result.code };
      },
      async openProject(path, observer) {
        const result = await browser.openFolder({ computerId, path }, observer);
        if (result.status === "error") return result;
        try {
          const project = await catalog.readProject(result.projectId, observer);
          const checkout = project.checkouts[0];
          if (!current() || observer.aborted || !checkout || checkout.path !== path || checkout.runtimeProjectId !== result.projectId
            || !matchStudioProjectCheckout(computerId, checkout, project)) return { status: "error", code: "target_changed" };
          return actions.openProject({ computerId, projectId: project.projectId, title: project.name })
            ? { status: "opened" } : { status: "error", code: "target_changed" };
        } catch (error: unknown) {
          console.warn("[studio-folders] Matrix Project readback unavailable", error instanceof Error ? error.name : "UnknownError");
          return { status: "error", code: observer.aborted || !current() ? "target_changed" : "unavailable" };
        }
      },
    } };
  }, [enabled, status, authority, api, ownerId, runtimeSlot, authGeneration, actions]);
}
