import { createContext } from "react";
import {
  StudioProjectIdSchema, StudioTabRefSchema,
  type StudioCheckout, type StudioComputerId, type StudioProjectCheckoutPort, type StudioProjectId, type StudioTabRef,
} from "@matrix-os/contracts/studio";
import type { ComputerIdentity } from "../computers/computer-identity.js";
import { studioHost } from "../registry/studio-host.js";

export const STUDIO_PROJECT_PAGE_PATH = "__project__";
type ProjectPageRef = Extract<StudioTabRef, { kind: "builtin" }>;

/** Project tabs name an owner Project. The logical tab computer never authorizes a checkout action. */
export function studioProjectPageRef(projectId: StudioProjectId): ProjectPageRef | null {
  if (!StudioProjectIdSchema.safeParse(projectId).success) return null;
  const parsed = StudioTabRefSchema.safeParse({ kind: "builtin", computerId: "local", path: STUDIO_PROJECT_PAGE_PATH, instance: projectId });
  return parsed.success && parsed.data.kind === "builtin" ? parsed.data : null;
}

export function studioProjectPageId(ref: StudioTabRef | null | undefined): StudioProjectId | null {
  if (ref?.kind !== "builtin" || ref.path !== STUDIO_PROJECT_PAGE_PATH || ref.computerId !== "local") return null;
  return StudioProjectIdSchema.safeParse(ref.instance).data ?? null;
}

/** For hosts with the shared Studio opener. Native startup can render the same registered ref in its own tab store. */
export function openStudioProjectPage({ projectId, title }: { projectId: StudioProjectId; title: string }): boolean {
  const ref = studioProjectPageRef(projectId);
  if (!ref) return false;
  studioHost.host.openTab(ref, { title });
  return true;
}

interface BindingLifetime {
  /** Changes with the verified authority. A retired binding aborts its signal. */
  readonly key: string;
  readonly signal: AbortSignal;
}

export type StudioProjectPageCatalog = BindingLifetime & Pick<StudioProjectCheckoutPort, "readProject">;
export type StudioProjectCloneBinding = BindingLifetime & Pick<StudioProjectCheckoutPort, "cloneHere" | "getCloneHere">;

export interface StudioProjectPageHost {
  catalog: StudioProjectPageCatalog | null;
  computerFor(computerId: StudioComputerId): { name: string; identity?: ComputerIdentity } | null;
  /** Only the exact current destination, authorized for the Project's catalog owner. */
  cloneBindingFor(computerId: StudioComputerId): StudioProjectCloneBinding | null;
  /** Revalidate the checkout and exact computer before opening its folder. */
  openCheckout?(checkout: StudioCheckout, signal?: AbortSignal): void | Promise<void>;
  /** Invalidate the owner's existing sidebar inventory after the bound producer confirms. */
  onCheckoutConfirmed?(checkout: StudioCheckout): void;
  fixComputer?(computerId: StudioComputerId): void;
}

export const StudioProjectPageContext = createContext<StudioProjectPageHost | null>(null);
