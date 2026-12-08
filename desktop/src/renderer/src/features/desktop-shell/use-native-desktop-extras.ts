import { useMemo } from "react";
import {
  DesktopExtrasHttpError,
  createDesktopExtrasClient,
  useDesktopExtras,
  type DesktopExtrasHandle,
  type DesktopExtrasTransport,
} from "@matrix-os/ui/desktop";
import { AppError } from "../../../../shared/app-error";
import type { ApiClient } from "../../lib/api";
import { useDesktopIcons } from "../../stores/desktop-icons";
import { useConnection } from "../../stores/connection";

function asHttpError(error: unknown): unknown {
  if (error instanceof AppError && typeof error.httpStatus === "number") return new DesktopExtrasHttpError(error.httpStatus);
  if (error instanceof AppError && error.detail === "os_view_state_conflict") return new DesktopExtrasHttpError(409);
  return error;
}

function nativeTransport(api: ApiClient): DesktopExtrasTransport {
  return {
    async load() {
      try {
        return await api.get<unknown>("/api/os-view-state?include=desktopExtras");
      } catch (error: unknown) {
        throw asHttpError(error);
      }
    },
    async patch(body) {
      try {
        return await api.patch<unknown>("/api/os-view-state?include=desktopExtras", body);
      } catch (error: unknown) {
        throw asHttpError(error);
      }
    },
  };
}

/**
 * The owner's Desktop preferences on Electron Desktop, from the same gateway
 * document Web Desktop reads. The icon store reloads on every `os-view:changed`,
 * so its icons reference doubles as the reload signal.
 */
export function useNativeDesktopExtras(api: ApiClient | null): DesktopExtrasHandle {
  const reloadKey = useDesktopIcons((state) => state.icons);
  const runtimeSlot = useConnection((state) => state.runtimeSlot);
  const authGeneration = useConnection((state) => state.authGeneration);
  // One client per computer and sign-in: requests carry that session (the main process cancels
  // stale ones), and a switch gives useDesktopExtras a new client, which starts fresh.
  const client = useMemo(
    () => api ? createDesktopExtrasClient(nativeTransport(api.forRuntime(runtimeSlot).forSession({ runtimeSlot, authGeneration }))) : null,
    [api, authGeneration, runtimeSlot],
  );
  return useDesktopExtras(client, reloadKey);
}
