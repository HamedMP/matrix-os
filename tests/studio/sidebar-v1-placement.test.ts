import { describe, expect, it } from "vitest";
import { resolveStudioLaunchPlacement, type StudioLaunchPlacementInput } from "../../packages/ui/src/studio/model/sidebar-v1-placement";

const A = "computer:main";
const B = "computer:build";
const A_CHECKOUT = { computerId: A, checkoutId: "checkout-main", path: "matrix-os" };
const B_CHECKOUT = { computerId: B, checkoutId: "checkout-build", path: "worktrees/matrix" };
const PROJECT = { kind: "project", projectId: "proj-42", homeComputerId: A, checkout: B_CHECKOUT } as const;

const place = (options: Partial<StudioLaunchPlacementInput> = {}) => resolveStudioLaunchPlacement({
  scope: { kind: "all" }, defaultComputerId: A, availableComputerIds: [A, B], ...options,
});

describe("V1 Terminal and Chat placement", () => {
  it("uses focused pane computer ahead of Project home and silently inherits its verified Space", () => {
    expect(place({ scope: PROJECT, focused: { computerId: B, spaceId: "user:focus", folder: B_CHECKOUT } }))
      .toEqual({ kind: "target", computerId: B, spaceId: "user:focus", folder: B_CHECKOUT });
    expect(place({ scope: PROJECT })).toEqual({ kind: "target", computerId: A, spaceId: null });
    expect(place({ scope: { ...PROJECT, checkout: A_CHECKOUT } }))
      .toEqual({ kind: "target", computerId: A, spaceId: null, folder: A_CHECKOUT });
  });

  it("keeps a selected Space independent from the winning computer and never guesses a Space", () => {
    const scope = { kind: "space", spaceId: "user:selected", computerIds: [A, B], computerContext: A } as const;
    expect(place({ scope, focused: { computerId: B, spaceId: "user:other" } }))
      .toEqual({ kind: "target", computerId: B, spaceId: "user:selected" });
    expect(place({ scope: { ...scope, computerContext: undefined } }))
      .toEqual({ kind: "choose-computer", reason: "ambiguous-space", spaceId: "user:selected" });
    expect(place({ focused: { computerId: B } })).toEqual({ kind: "target", computerId: B, spaceId: null });
  });

  it("keeps the explicit choice outside the old folder and asks again when the exact authority retires", () => {
    expect(place({ scope: PROJECT, focused: { computerId: A, folder: A_CHECKOUT }, requestedComputerId: B }))
      .toEqual({ kind: "target", computerId: B, spaceId: null, folder: B_CHECKOUT });
    expect(place({ scope: PROJECT, focused: { computerId: B }, availableComputerIds: [A] }))
      .toEqual({ kind: "choose-computer", reason: "unavailable", computerId: B, spaceId: null });
    expect(place({ scope: PROJECT, availableComputerIds: [B] }))
      .toEqual({ kind: "choose-computer", reason: "unavailable", computerId: A, spaceId: null });
  });
});
