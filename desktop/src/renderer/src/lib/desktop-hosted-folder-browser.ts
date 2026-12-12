import { useEffect, useMemo, useState } from "react";
import { z } from "zod/v4";
import { createGatewayFolderBrowser } from "@matrix-os/client";
import { CHAT_EXPECTED_TARGET_HEADER, ChatDefaultsWriteTargetSchema, encodeChatExpectedTargetHeader, MatrixComputerRuntimeSlotSchema, TerminalWorkspaceIdSchema } from "@matrix-os/contracts";
import {
  isHomeRelativeFolderPath, matchStudioProjectCheckout, studioComputerIdForSlot, studioHostedProjectCheckoutPath,
  StudioFolderBrowserErrorCodeSchema, StudioHostedProjectCheckoutResponseSchema, StudioProjectCheckoutError,
  type StudioCheckout, type StudioComputerId,
} from "@matrix-os/contracts/studio";
import type { StudioFolderBrowserBinding, StudioProjectPageCatalog } from "@matrix-os/ui/studio";
import type { DesktopProjectOpen } from "../features/studio/desktop-project-checkout-occurrences";
import { createComputerTab } from "../features/terminal-window/computer-terminals";
import type { ApiClient } from "./api";
import { AppError } from "./errors";
import { studioTerminalNames } from "./studio-terminal-host";
import { useConnection } from "../stores/connection";

const RuntimeIdentity = z.object({ runtime: z.object({ machineId: ChatDefaultsWriteTargetSchema.shape.machineId, runtimeSlot: MatrixComputerRuntimeSlotSchema }) });
const READ_OPTIONS = { maxBytes: 512 * 1024, timeoutMs: 10_000 };

async function observeRuntime(client: ApiClient, signal: AbortSignal) {
  const reply = await client.get<unknown>("/api/system/info", {
    ...READ_OPTIONS, maxBytes: 64 * 1024, cache: "no-store", retainSessionOnReadDenial: true, signal,
  });
  const result = RuntimeIdentity.safeParse(reply);
  return result.success ? result.data.runtime : null;
}

export interface DesktopHostedFolderBrowser {
  computerId: StudioComputerId;
  browser: StudioFolderBrowserBinding;
  catalog: StudioProjectPageCatalog;
  current(): boolean;
}

interface HostedActions {
  openProject(project: DesktopProjectOpen): boolean;
}

/** Use the current Main-authorized runtime, even if Studio's sidebar is browsing another computer. */
export function useDesktopHostedFolderBrowser(enabled: boolean, actions: HostedActions): DesktopHostedFolderBrowser | null {
  const api = useConnection((state) => state.api);
  const status = useConnection((state) => state.status);
  const ownerId = useConnection((state) => state.userId);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  const [revision, advance] = useState(0);
  const [authority, setAuthority] = useState<{
    api: NonNullable<typeof api>; ownerId: string; runtimeSlot: string; authGeneration: number;
    machineId: string; lifetime: AbortController;
  }>();

  useEffect(() => {
    if (!enabled || status !== "signed-in" || !api || !ownerId || !runtimeSlot) return;
    const lifetime = new AbortController();
    const identity = { api, ownerId, runtimeSlot, authGeneration, lifetime };
    const client = api.forSession({ runtimeSlot, authGeneration });
    void observeRuntime(client, lifetime.signal).then((observed) => {
      if (!lifetime.signal.aborted && observed?.runtimeSlot === runtimeSlot) {
        setAuthority({ ...identity, machineId: observed.machineId });
      }
    }).catch((error: unknown) => {
      if (!lifetime.signal.aborted) console.warn("[studio-folders] Matrix runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
    });
    return () => lifetime.abort();
  }, [enabled, status, api, ownerId, runtimeSlot, authGeneration, revision]);

  return useMemo(() => {
    if (!enabled || status !== "signed-in" || !authority || authority.api !== api || authority.ownerId !== ownerId
      || authority.runtimeSlot !== runtimeSlot || authority.authGeneration !== authGeneration || authority.lifetime.signal.aborted) return null;
    const { machineId, lifetime } = authority;
    const { signal } = lifetime;
    const target = { ownerId, machineId, runtimeSlot };
    const computerId = studioComputerIdForSlot(runtimeSlot);
    const key = JSON.stringify([ownerId, machineId, runtimeSlot, authGeneration, revision]);
    const current = () => {
      const connection = useConnection.getState();
      return !signal.aborted && connection.status === "signed-in" && connection.api === api && connection.userId === ownerId
        && connection.runtimeSlot === runtimeSlot && connection.authGeneration === authGeneration;
    };
    const client = api.forSession({ runtimeSlot, authGeneration });
    const headers = { [CHAT_EXPECTED_TARGET_HEADER]: encodeChatExpectedTargetHeader(target) };
    const retire = () => {
      if (!current()) return;
      lifetime.abort();
      advance((value) => value + 1);
    };
    async function verify(observer: AbortSignal) {
      if (!current() || observer.aborted) return false;
      const observed = await observeRuntime(client, observer);
      if (!current() || observer.aborted) return false;
      if (!observed) throw new StudioProjectCheckoutError("unavailable");
      if (observed.machineId === machineId && observed.runtimeSlot === runtimeSlot) return true;
      retire();
      return false;
    }
    const targetRefusal = (error: unknown) => error instanceof AppError && (error.detail === "target_changed"
      || (error.httpStatus === 409 && error.detail === undefined));
    const browser = createGatewayFolderBrowser({
      target: { ...target, computerId }, isCurrent: current,
      async request(path, request) {
        if (!current() || request.signal.aborted) return null;
        const options = { ...READ_OPTIONS, headers, signal: AbortSignal.any([signal, request.signal]) };
        try {
          if (!await verify(options.signal) || !current() || options.signal.aborted) return null;
          const value = request.method === "GET"
            ? await client.get<unknown>(path, { ...options, cache: "no-store", retainSessionOnReadDenial: true })
            : await client.post<unknown>(path, request.body, options);
          if (!await verify(options.signal) || !current() || options.signal.aborted) return null;
          return Response.json(value);
        } catch (error: unknown) {
          if (!current() || request.signal.aborted) return null;
          if (targetRefusal(error)) { retire(); return null; }
          if (!(error instanceof AppError)) throw error;
          const code = StudioFolderBrowserErrorCodeSchema.safeParse(error.detail);
          const failure = code.success ? code.data : error.detail === "folder_request_conflict" ? "request_conflict"
            : error.category === "timeout" ? "timeout" : error.category === "offline" ? "offline" : undefined;
          const status = error.httpStatus && error.httpStatus >= 400 && error.httpStatus <= 599 ? error.httpStatus : 503;
          return Response.json(failure ? { status: "error", code: failure } : {}, { status });
        }
      },
    });
    const catalog: StudioProjectPageCatalog = { key, signal, computerId, async readProject(projectId, observer) {
      if (!current() || observer?.aborted) throw new StudioProjectCheckoutError("wrong_target");
      const observed = AbortSignal.any([signal, AbortSignal.timeout(READ_OPTIONS.timeoutMs), ...(observer ? [observer] : [])]);
      if (!await verify(observed) || !current() || observed.aborted) throw new StudioProjectCheckoutError("wrong_target");
      const wire = await client.get<unknown>(studioHostedProjectCheckoutPath(projectId), {
        ...READ_OPTIONS, headers, signal: observed, cache: "no-store", retainSessionOnReadDenial: true,
      }).catch((error: unknown) => {
        if (!observed.aborted && targetRefusal(error)) retire();
        throw error;
      });
      if (!await verify(observed) || !current() || observed.aborted) throw new StudioProjectCheckoutError("wrong_target");
      const { project } = StudioHostedProjectCheckoutResponseSchema.parse(wire);
      if (project.projectId !== projectId || project.checkouts[0]?.computerId !== computerId) {
        throw new StudioProjectCheckoutError("wrong_target");
      }
      return project;
    } };

    function checkoutLauncher(checkout: StudioCheckout) {
      const { projectId, runtimeProjectId, path } = checkout;
      if (!runtimeProjectId || !isHomeRelativeFolderPath(path)) return undefined;
      return async (observer: AbortSignal, occurrence: AbortSignal, isActive: () => boolean) => {
        const requireCheckout = async (check: AbortSignal) => {
          const latest = await catalog.readProject(projectId, check);
          if (!matchStudioProjectCheckout(computerId, checkout, latest)) throw new StudioProjectCheckoutError("wrong_target");
        };
        await requireCheckout(observer);
        const requestSignal = AbortSignal.any([signal, occurrence, AbortSignal.timeout(READ_OPTIONS.timeoutMs)]);
        const check = AbortSignal.any([requestSignal, observer]);
        const assertCurrent = async () => {
          if (!await verify(check) || !current() || !isActive() || check.aborted) throw new StudioProjectCheckoutError("wrong_target");
        };
        async function post<T>(route: string, body: unknown, createsTerminal = false) {
          await assertCurrent();
          if (createsTerminal) await requireCheckout(check);
          check.throwIfAborted();
          if (!current() || !isActive()) throw new StudioProjectCheckoutError("wrong_target");
          // Wait for the admitted write even if the Overview is temporarily hidden.
          const result = await client.post<T>(route, body, { ...READ_OPTIONS, headers, signal: requestSignal }).catch((error: unknown) => {
            if (!requestSignal.aborted && targetRefusal(error)) retire();
            throw error;
          });
          await assertCurrent();
          return result;
        }
        const ensured = await post<{ workspace: { id: string } }>("/api/terminal/workspaces/ensure", { projectId: runtimeProjectId });
        const workspaceId = TerminalWorkspaceIdSchema.parse(ensured.workspace.id);
        return createComputerTab({ post: (route, body) => post(route, body, true) }, { workspaceId, cwd: path }, studioTerminalNames());
      };
    }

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
          return actions.openProject({ computerId, projectId: project.projectId, title: project.name,
            accepted: { checkout, authority: signal, launchTerminal: checkoutLauncher(checkout) } })
            ? { status: "opened" } : { status: "error", code: "target_changed" };
        } catch (error: unknown) {
          console.warn("[studio-folders] Matrix Project readback unavailable", error instanceof Error ? error.name : "UnknownError");
          return { status: "error", code: observer.aborted || !current() ? "target_changed" : "unavailable" };
        }
      },
    } };
  }, [enabled, status, authority, api, ownerId, runtimeSlot, authGeneration, actions, revision]);
}
