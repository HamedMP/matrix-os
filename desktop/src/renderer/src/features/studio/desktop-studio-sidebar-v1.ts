import type { UiConfigSurface } from "@matrix-os/contracts/studio";
import { studioSidebarV1Pin, type StudioSidebarV1Scope } from "@matrix-os/ui/studio/model";
import type { StudioSpacesController, UiConfigPatch, UiConfigWriteResult } from "@matrix-os/ui/studio";
import { toast } from "sonner";

/** Keep the existing desktop chooser's computer selection until it consumes the shared placement model. */
export function sidebarScopeComputer(scope: StudioSidebarV1Scope): string {
  if (scope.kind === "computer") return scope.id;
  if (scope.kind === "all") return "all";
  return scope.computerId ?? "all";
}

export async function writeDesktopSidebarScopePin(
  scope: StudioSidebarV1Scope,
  pinned: boolean,
  patch: (input: UiConfigPatch<UiConfigSurface>) => Promise<UiConfigWriteResult>,
  ownerSpaces?: StudioSpacesController,
): Promise<void> {
  const pin = studioSidebarV1Pin(scope);
  if (!pin) return;
  try {
    if (pin.kind === "space" && pin.id.startsWith("user:")) {
      const authority = ownerSpaces?.captureAuthority();
      const snapshot = ownerSpaces?.getSnapshot();
      const record = snapshot?.status === "ready" ? snapshot.spaces.find(({ id }) => `user:${id}` === pin.id) : undefined;
      if (!authority || !record || !ownerSpaces) {
        toast.error("Couldn't update the Space pin.");
        return;
      }
      if (record.pinned !== pinned) {
        await ownerSpaces.update({ id: record.id, baseRevision: record.revision, pinned }, {
          canDispatch: () => ownerSpaces.captureAuthority() === authority,
        });
      }
      return;
    }
    const result = await patch((config) => {
      if (!("pins" in config)) return null;
      const matches = (entry: { kind: string; id: string }) => entry.kind === pin.kind && entry.id === pin.id;
      if (config.pins.some(matches) === pinned) return null;
      return { pins: pinned ? [...config.pins, pin] : config.pins.filter((entry) => !matches(entry)) };
    });
    if (!result.ok) toast.error("Couldn't update the sidebar pin.");
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    console.warn("[studio] sidebar pin failed", error instanceof Error ? error.name : "UnknownError");
    toast.error("Couldn't update the sidebar pin.");
  }
}
