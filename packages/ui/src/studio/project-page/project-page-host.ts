import { createContext } from "react";
import {
  STUDIO_LOCAL_COMPUTER_ID, StudioComputerIdSchema, StudioProjectIdSchema, StudioTabRefSchema,
  type StudioCheckout, type StudioCheckoutRef, type StudioComputerId, type StudioProjectCheckoutPort, type StudioProjectId, type StudioTabRef,
} from "@matrix-os/contracts/studio";
import type { ComputerIdentity } from "../computers/computer-identity.js";
import { studioHost } from "../registry/studio-host.js";

export const STUDIO_PROJECT_PAGE_PATH = "__project__";
type ProjectPageRef = Extract<StudioTabRef, { kind: "builtin" }>;

function isProjectPageComputer(computerId: StudioComputerId): boolean {
  return computerId === STUDIO_LOCAL_COMPUTER_ID
    || (computerId.startsWith("computer:") && StudioComputerIdSchema.safeParse(computerId).success);
}

/** Local names the installation owner catalog. Hosted refs identify a runtime catalog without authorizing it. */
export function studioProjectPageRef(projectId: StudioProjectId, computerId: StudioComputerId = STUDIO_LOCAL_COMPUTER_ID): ProjectPageRef | null {
  if (!StudioProjectIdSchema.safeParse(projectId).success || !isProjectPageComputer(computerId)) return null;
  const parsed = StudioTabRefSchema.safeParse({ kind: "builtin", computerId, path: STUDIO_PROJECT_PAGE_PATH, instance: projectId });
  return parsed.success && parsed.data.kind === "builtin" ? parsed.data : null;
}

export function studioProjectPageId(ref: StudioTabRef | null | undefined): StudioProjectId | null {
  if (ref?.kind !== "builtin" || ref.path !== STUDIO_PROJECT_PAGE_PATH || !isProjectPageComputer(ref.computerId)) return null;
  return StudioProjectIdSchema.safeParse(ref.instance).data ?? null;
}

/** For hosts with the shared Studio opener. Native startup can render the same registered ref in its own tab store. */
export function openStudioProjectPage({ projectId, title, computerId }: { projectId: StudioProjectId; title: string; computerId?: StudioComputerId }): boolean {
  const ref = studioProjectPageRef(projectId, computerId);
  if (!ref) return false;
  studioHost.host.openTab(ref, { title });
  return true;
}

interface BindingLifetime {
  /** Changes with the verified authority. A retired binding aborts its signal. */
  readonly key: string;
  readonly signal: AbortSignal;
}

export type StudioProjectPageCatalog = BindingLifetime & Pick<StudioProjectCheckoutPort, "readProject"> & {
  /** Omit for the installation catalog. Hosted catalogs supply the exact computer from their verified binding. */
  readonly computerId?: StudioComputerId;
};
export type StudioProjectCloneBinding = BindingLifetime & Pick<StudioProjectCheckoutPort, "cloneHere" | "getCloneHere">;

export interface StudioProjectCheckoutOccurrence {
  readonly checkout: StudioCheckoutRef;
  /** The accepted tab selection lifetime. Closing the folder picker does not retire it. */
  readonly signal: AbortSignal;
  /** A host supplies this only when it can launch in the exact current checkout and computer. */
  startTerminal?(checkout: StudioCheckout, signal: AbortSignal): void | Promise<void>;
}

export interface StudioProjectPageHost {
  catalog: StudioProjectPageCatalog | null;
  computerFor(computerId: StudioComputerId): { name: string; identity?: ComputerIdentity } | null;
  /** The verified checkout accepted into this tab, if supplied by the opening host. */
  checkoutForTab?(tabId: string): StudioProjectCheckoutOccurrence | null;
  /** Only the exact current destination, authorized for the Project's catalog owner. */
  cloneBindingFor(computerId: StudioComputerId): StudioProjectCloneBinding | null;
  /** Revalidate the checkout and exact computer before opening its folder. */
  openCheckout?(checkout: StudioCheckout, signal?: AbortSignal): void | Promise<void>;
  /** Invalidate the owner's existing sidebar inventory after the bound producer confirms. */
  onCheckoutConfirmed?(checkout: StudioCheckout): void;
  fixComputer?(computerId: StudioComputerId): void;
}

export const StudioProjectPageContext = createContext<StudioProjectPageHost | null>(null);
