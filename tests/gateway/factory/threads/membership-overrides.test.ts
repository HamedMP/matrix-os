/**
 * Membership resolution with Control Tower's manual links (spec 2730 "Who can
 * do what"): a Linear author maps by email first, then by the owner's manual
 * link; a GitHub author maps through a linked login. A failing lookup never grants.
 */
import { describe, expect, it } from "vitest";
import { createFactoryMembership } from "../../../../packages/gateway/src/factory/threads/membership.js";

const directory = {
  isProjectMember: async (projectId: string, userId: string) => projectId === "proj_demo" && ["user_nima", "user_lin"].includes(userId),
  userForEmail: async (email: string) => (email === "nima@example.com" ? "user_nima" : null),
  userForLinearUser: async (linearUserId: string) => (linearUserId === "lin-manual" ? "user_lin" : linearUserId === "lin-nima" ? "user_lin" : null),
  userForGithubLogin: async (login: string) => (login === "lin-gh" ? "user_lin" : null),
};

describe("membership with manual links", () => {
  // Fault detected: a member whose Linear email differs from Matrix stayed "anyone else" after the owner linked them.
  it("maps a Linear author through the manual link when the email matches no one", async () => {
    const membership = createFactoryMembership(directory, () => undefined);
    expect(await membership.resolve("proj_demo", { kind: "linear", userId: "lin-manual", email: "lin@personal.example", name: "Lin" }))
      .toMatchObject({ author: "user:user_lin", member: true });
    // The email match wins over a manual link for the same Linear user.
    expect(await membership.resolve("proj_demo", { kind: "linear", userId: "lin-nima", email: "nima@example.com", name: "Nima" }))
      .toMatchObject({ author: "user:user_nima", member: true });
    expect(await membership.resolve("proj_demo", { kind: "linear", userId: "lin-unknown", email: null, name: "X" }))
      .toMatchObject({ author: "external:linear:lin-unknown", member: false });
  });

  it("maps a GitHub author through a linked login and treats a failing lookup as a non-member", async () => {
    const membership = createFactoryMembership(directory, () => undefined);
    expect(await membership.resolve("proj_demo", { kind: "github", login: "lin-gh", repoWriter: true })).toMatchObject({ author: "user:user_lin", member: true });
    const failing = createFactoryMembership({ ...directory, userForLinearUser: async () => { throw new Error("StoreDown"); } }, () => undefined);
    expect(await failing.resolve("proj_demo", { kind: "linear", userId: "lin-manual", email: null, name: "Lin" })).toMatchObject({ member: false });
  });

  // Fault detected: a linked member who lost write access on the repo kept approving and stopping runs from PR comments.
  it("ignores a linked GitHub login when the webhook reports no current write access", async () => {
    const membership = createFactoryMembership(directory, () => undefined);
    for (const repoWriter of [false, undefined]) {
      expect(await membership.resolve("proj_demo", { kind: "github", login: "lin-gh", repoWriter }))
        .toMatchObject({ author: "external:github:lin-gh", member: false, userId: null });
    }
  });
});
