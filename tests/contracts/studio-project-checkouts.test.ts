import { describe, expect, it } from "vitest";
import * as studio from "@matrix-os/contracts/studio";

const projectId = "proj_owner_project";
const main = "local";
const sibling = "ssh:ci";
const intent = { projectId, computerId: sibling, clientRequestId: "req_clone_1" };
const mainCheckout = {
  projectId, computerId: main, checkoutId: "checkout_main", path: "/home/owner/matrix-os",
  git: { branch: "topic", ahead: 2, behind: 0, status: "dirty" },
};
const siblingCheckout = {
  projectId, computerId: sibling, checkoutId: "checkout_ci", path: "/home/owner/projects/matrix-os",
  git: { branch: "main", ahead: 0, behind: 0, status: "clean" },
};

describe("Studio V1 checkout wire", () => {
  it("preserves Project home and independent checkout identity and Git facts", () => {
    const snapshot = {
      projectId, name: "matrix-os", homeComputerId: main, homeState: "ready",
      checkouts: [mainCheckout, siblingCheckout],
      targets: [
        { computerId: main, state: { status: "ready", checkouts: [
          { projectId, computerId: main, checkoutId: mainCheckout.checkoutId },
        ] } },
        { computerId: "computer:primary", state: { status: "offline" } },
      ],
    };
    expect(studio.StudioProjectSchema.parse(snapshot)).toEqual(snapshot);
    expect(studio.StudioProjectSchema.safeParse({ ...snapshot, homeComputerId: null }).success).toBe(false);
    const foreign = { ...siblingCheckout, projectId: "proj_other" };
    expect(studio.StudioProjectSchema.safeParse({ ...snapshot, checkouts: [mainCheckout, foreign] }).success).toBe(false);
  });

  it("round-trips an unknown comparison and rejects false zero divergence", () => {
    const unknown = { ...mainCheckout, git: { branch: "main", ahead: null, behind: null, status: "unavailable" } };
    expect(studio.StudioCheckoutSchema.parse(unknown)).toEqual(unknown);
    expect(studio.StudioCheckoutSchema.safeParse({ ...unknown, git: { ...unknown.git, status: "not_git" } }).success).toBe(false);
    expect(studio.StudioCheckoutSchema.safeParse({ ...unknown, git: { ...unknown.git, behind: 0 } }).success).toBe(false);
  });

  it("preserves a pending attempt and distinguishes absence from confirmed registration", () => {
    const pending = { ...intent, status: "pending" };
    const confirmed = { ...intent, status: "confirmed", checkout: siblingCheckout };
    const absent = { ...intent, status: "not_found" };
    expect(studio.StudioCloneResultSchema.parse(pending)).toEqual(pending);
    expect(studio.StudioCloneResultSchema.parse(confirmed)).toEqual(confirmed);
    expect(studio.StudioCloneReadResultSchema.parse(absent)).toEqual(absent);
    expect(studio.StudioCloneResultSchema.safeParse({ ...intent, status: "confirmed", folder: siblingCheckout.path }).success).toBe(false);
    expect(studio.StudioCloneResultSchema.safeParse({ ...pending, checkout: siblingCheckout }).success).toBe(false);
  });

  it("rejects a confirmed checkout for the wrong project or computer and mismatched request readback", () => {
    const confirmed = { ...intent, status: "confirmed", checkout: siblingCheckout };
    expect(studio.StudioCloneResultSchema.safeParse({ ...confirmed, checkout: mainCheckout }).success).toBe(false);
    expect(studio.StudioCloneResultSchema.safeParse({
      ...confirmed, checkout: { ...siblingCheckout, projectId: "proj_other" },
    }).success).toBe(false);
    expect(studio.parseStudioCloneReadResult(intent, confirmed)).toEqual(confirmed);
    expect(studio.parseStudioCloneReadResult({ ...intent, clientRequestId: "req_clone_2" }, confirmed)).toBeNull();
    expect(studio.parseStudioCloneReadResult({ ...intent, computerId: main }, confirmed)).toBeNull();
  });

  it("requires the original target and destination without caller-supplied clone authority", () => {
    const input = { ...intent, parentFolder: "projects", name: "matrix-os" };
    expect(studio.StudioCloneHereInputSchema.parse(input)).toEqual(input);
    expect(studio.StudioCloneHereInputSchema.safeParse({ ...input, url: "https://github.com/other/project" }).success).toBe(false);
    expect(studio.StudioCloneHereInputSchema.safeParse({ ...input, parentFolder: "projects/../other" }).success).toBe(false);
    expect(studio.StudioCloneHereInputSchema.safeParse({ ...input, name: ".." }).success).toBe(false);
  });

  it("only offers verified clone defaults on a ready target and keeps the recipe label cosmetic", () => {
    const cloneDestination = { parentFolder: "/home/owner/projects", name: "matrix-os", recipeLabel: "owner/matrix-os" };
    const ready = { status: "ready", checkouts: [], cloneDestination };
    expect(studio.StudioProjectTargetStateSchema.parse(ready)).toEqual(ready);
    expect(studio.StudioProjectTargetStateSchema.safeParse({ status: "offline", cloneDestination }).success).toBe(false);
    expect(studio.StudioProjectTargetStateSchema.safeParse({
      ...ready, cloneDestination: { ...cloneDestination, recipeLabel: "https://github.com/owner/matrix-os" },
    }).success).toBe(false);
  });

  it("uses the same opaque Project ID in the Project result and the restored Studio tab", () => {
    const largest = "proj_" + "p".repeat(123);
    expect(studio.StudioProjectIdSchema.parse(largest)).toBe(largest);
    expect(studio.StudioTabRefSchema.safeParse({
      kind: "builtin", computerId: main, path: "__project__", instance: largest,
    }).success).toBe(true);
    expect(studio.StudioProjectIdSchema.safeParse(largest + "x").success).toBe(false);
  });

  it("rejects Home and clone promises in a runtime-local hosted readback", () => {
    const computerId = "computer:primary";
    const ref = { projectId, checkoutId: mainCheckout.checkoutId, computerId };
    const target = { computerId, state: { status: "ready", checkouts: [ref] } };
    const project = {
      projectId, name: "matrix-os", homeComputerId: null, homeState: "unset",
      checkouts: [{ ...mainCheckout, ...ref, path: "work/matrix-os", runtimeProjectId: projectId }],
      targets: [target],
    };
    const valid = (value: object) => studio.StudioHostedProjectCheckoutResponseSchema.safeParse({ project: value }).success;
    expect(valid(project)).toBe(true);
    expect(valid({ ...project, homeComputerId: computerId, homeState: "ready" })).toBe(false);
    expect(valid({ ...project, targets: [{
      ...target, state: { ...target.state, cloneDestination: {
        parentFolder: "work", name: "matrix-os", recipeLabel: "owner/matrix-os",
      } },
    }] })).toBe(false);
  });

  it("matches the resolved checkout to the exact selected computer and its ready Project readback", () => {
    const snapshot = studio.StudioProjectSchema.parse({
      projectId, name: "matrix-os", homeComputerId: main, homeState: "ready",
      checkouts: [mainCheckout, siblingCheckout],
      targets: [
        { computerId: main, state: { status: "ready", checkouts: [{ projectId, computerId: main, checkoutId: mainCheckout.checkoutId }] } },
        { computerId: sibling, state: { status: "ready", checkouts: [{ projectId, computerId: sibling, checkoutId: siblingCheckout.checkoutId }] } },
      ],
    });
    const { git: _git, ...resolved } = siblingCheckout;
    const match = (project: studio.StudioProject) => studio.matchStudioProjectCheckout(sibling, resolved, project);
    expect(match(snapshot)).toEqual(siblingCheckout);
    expect(studio.matchStudioProjectCheckout(main, resolved, snapshot)).toBeNull();
    expect(match({ ...snapshot, projectId: "proj_other" })).toBeNull();
    expect(match({ ...snapshot, checkouts: [mainCheckout, { ...siblingCheckout, path: "/home/owner/other" }] })).toBeNull();
    expect(match({ ...snapshot, targets: [{ computerId: sibling, state: { status: "offline" } }] })).toBeNull();
    expect(match({ ...snapshot, targets: [{ computerId: sibling, state: { status: "ready", checkouts: [] } }] })).toBeNull();
    expect(match({ ...snapshot, targets: [...snapshot.targets, snapshot.targets[1]!] })).toBeNull();
    expect(match({ ...snapshot, checkouts: [...snapshot.checkouts, siblingCheckout] })).toBeNull();
  });
});
