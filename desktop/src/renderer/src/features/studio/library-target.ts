import { useLayoutEffect, useRef } from "react";
import { libraryLaunch, type SidebarOwnerSpaces, type StudioSidebarV1Scope } from "@matrix-os/ui/studio/model";
import type { StudioProject } from "@matrix-os/contracts/studio";

// Only actual machine changes update the default. Opening a directory, Inbox or
// an unplaced Space must not implicitly switch back to the connected runtime.
export function useLibraryTarget(
  scope: StudioSidebarV1Scope,
  owner: SidebarOwnerSpaces,
  authority: string | null | undefined,
  connected: string,
  selection: string,
  terminalComputer?: string | null,
) {
  const recent = useRef({ authority, connected, id: connected });
  const last = recent.current.authority === authority && recent.current.connected === connected ? recent.current.id : connected;
  const fallback = scope.kind === "all" && selection !== "all" ? selection : (terminalComputer ?? last);
  const launch = libraryLaunch(scope, owner, fallback);
  const id = launch?.computerId;
  useLayoutEffect(() => {
    recent.current = { authority, connected, id: id ?? last };
  }, [authority, connected, id, last]);
  return launch;
}

export function localCheckoutRoot(project: StudioProject, id: string) {
  if (project.projectId !== id) return null;
  const state = project.targets.find((target) => target.computerId === "local")?.state;
  if (state?.status !== "ready") return null;
  const matches = project.checkouts.filter(
    (checkout) =>
      checkout.computerId === "local" &&
      state.checkouts.some(
        (ref) => ref.checkoutId === checkout.checkoutId && ref.projectId === id && ref.computerId === "local",
      ),
  );
  return matches.length === 1 && matches[0]?.path.startsWith("/") ? matches[0].path : null;
}
