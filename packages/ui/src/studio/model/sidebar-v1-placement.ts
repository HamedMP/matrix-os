export interface StudioLaunchFolder {
  computerId: string;
  path: string;
  checkoutId?: string;
}

export type StudioLaunchScope =
  | { kind: "all" }
  | { kind: "computer"; computerId: string }
  | { kind: "space"; spaceId: string; computerIds: readonly string[]; computerContext?: string }
  | { kind: "project"; projectId: string; homeComputerId?: string | null; soleCheckoutComputerId?: string; checkout?: StudioLaunchFolder };

export interface StudioLaunchPlacementInput {
  scope: StudioLaunchScope;
  /** A verified, currently focused live pane. The host drops stale or background focus before calling. */
  focused?: { computerId: string; spaceId?: string | null; folder?: StudioLaunchFolder } | null;
  /** The user completed a computer chooser or used the fresh tab's switcher. */
  requestedComputerId?: string;
  defaultComputerId?: string;
  /** Exact IDs eligible for this operation. Terminal and Chat can have different capabilities. */
  availableComputerIds: readonly string[];
}

export type StudioLaunchPlacement =
  | { kind: "target"; computerId: string; spaceId: string | null; folder?: StudioLaunchFolder }
  | { kind: "choose-computer"; reason: "unavailable" | "ambiguous-space" | "no-target"; spaceId: string | null; computerId?: string };

function computerForScope(scope: StudioLaunchScope, defaultComputerId: string | undefined): string | undefined {
  switch (scope.kind) {
    case "all": return defaultComputerId;
    case "computer": return scope.computerId;
    case "space": {
      const computers = [...new Set(scope.computerIds)];
      return scope.computerContext ?? (computers.length === 1 ? computers[0] : undefined);
    }
    case "project": return scope.homeComputerId ?? scope.soleCheckoutComputerId;
  }
}

/** Resolves placement only. The host captures and rechecks the verified binding at dispatch and result acceptance. */
export function resolveStudioLaunchPlacement(input: StudioLaunchPlacementInput): StudioLaunchPlacement {
  const { scope, focused, requestedComputerId, defaultComputerId, availableComputerIds } = input;
  const spaceId = scope.kind === "space" ? scope.spaceId : focused?.spaceId ?? null;
  const computerId = requestedComputerId ?? focused?.computerId ?? computerForScope(scope, defaultComputerId);
  if (!computerId) {
    const ambiguous = scope.kind === "space" && new Set(scope.computerIds).size > 1;
    return { kind: "choose-computer", reason: ambiguous ? "ambiguous-space" : "no-target", spaceId };
  }
  if (!availableComputerIds.includes(computerId)) {
    return { kind: "choose-computer", reason: "unavailable", computerId, spaceId };
  }
  const checkout = scope.kind === "project" ? scope.checkout : undefined;
  const folder = [focused?.folder, checkout].find((candidate) => candidate?.computerId === computerId);
  return { kind: "target", computerId, spaceId, ...(folder ? { folder } : {}) };
}
