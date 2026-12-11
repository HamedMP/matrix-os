import { studioComputerKind, type StudioCheckoutRef, type StudioProjectCatalog, type StudioProjectHome } from "@matrix-os/contracts/studio";
import type { SidebarComputerSource } from "@matrix-os/ui/studio/model";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "../../lib/operator";

type DeviceAuthority = { deviceId: string };
type ReadScope = { authority: DeviceAuthority; revision: number };
type Snapshot = { authority: DeviceAuthority; status: "ready" | "unavailable"; projects: StudioProjectCatalog["projects"] };
const EMPTY_PROJECTS: readonly StudioProjectCatalog["projects"][number][] = [];

export function withAcceptedNativeProjects(computer: SidebarComputerSource, catalog: typeof EMPTY_PROJECTS): SidebarComputerSource {
  if (!isNativeProjectComputer(computer.id)) return computer;
  const projects = catalog.flatMap(({ projectId, name, homeComputerId }) => (
    homeComputerId === computer.id && !computer.projects.some(({ id }) => id === projectId) ? [{ id: projectId, name }] : []
  ));
  return projects.length ? { ...computer, projects: [...computer.projects, ...projects] } : computer;
}

export function isNativeProjectComputer(id?: string): boolean {
  const kind = id && studioComputerKind(id);
  return kind === "local" || kind === "ssh";
}

/** Use the verified installation ID from useStudioDeviceId, shared with the host's accepted-open action. */
export function useNativeStudioProjects(deviceId: string | undefined) {
  const authority = useMemo(() => deviceId ? { deviceId } : null, [deviceId]);
  const scope = useRef<ReadScope | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);

  const reload = useCallback(async (current: ReadScope) => {
    const revision = ++current.revision;
    try {
      const response = await invoke("studio:project-checkout-list", {});
      if (scope.current !== current || current.revision !== revision) return;
      if (response.status === "ok") {
        setSnapshot({ authority: current.authority, status: "ready", projects: response.result.projects });
      } else {
        setSnapshot({ authority: current.authority, status: "unavailable", projects: [] });
      }
    } catch (error: unknown) {
      if (scope.current !== current || current.revision !== revision) return;
      console.warn("[studio-projects] Native list unavailable", error instanceof Error ? error.name : "UnknownError");
      setSnapshot({ authority: current.authority, status: "unavailable", projects: [] });
    }
  }, []);

  useLayoutEffect(() => {
    if (!authority) return;
    const current: ReadScope = { authority, revision: 0 };
    scope.current = current;
    void reload(current);
    return () => { scope.current = null; };
  }, [authority, reload]);

  const onAcceptedHome = useCallback(async (checkout: StudioCheckoutRef, result: StudioProjectHome) => {
    const current = scope.current;
    if (!current || current.authority !== authority || !isNativeProjectComputer(checkout.computerId) || !isNativeProjectComputer(result.homeComputerId)
      || checkout.projectId !== result.projectId) return;
    await reload(current);
  }, [authority, reload]);

  const active = snapshot?.authority === authority ? snapshot : null;
  return {
    status: active?.status ?? (authority ? "loading" : "unavailable"),
    projects: active?.projects ?? EMPTY_PROJECTS,
    onAcceptedHome,
  };
}
