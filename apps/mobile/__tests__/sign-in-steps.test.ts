import { signInSteps, stepHasBack, type SignInStepsState } from "@/lib/sign-in-steps";

// The sign-in screen pushes these onto a native stack. Each list is what the
// user has walked through, so a step's back (button or edge swipe) must land
// on the one before it in the list.
const state = (overrides: Partial<SignInStepsState>): SignInStepsState => ({
  view: { name: "welcome" },
  emailStep: "email",
  codeAfterPassword: false,
  signUpStep: "form",
  ...overrides,
});

describe("signInSteps", () => {
  it("starts on the welcome screen alone", () => {
    expect(signInSteps(state({}))).toEqual(["welcome"]);
  });

  it("stacks the email steps over the welcome screen in the order they were reached", () => {
    expect(signInSteps(state({ view: { name: "email" } }))).toEqual(["welcome", "email"]);
    expect(signInSteps(state({ view: { name: "email" }, emailStep: "password" }))).toEqual([
      "welcome",
      "email",
      "password",
    ]);
  });

  it("keeps the password step under the code when the code was asked for from it", () => {
    expect(signInSteps(state({ view: { name: "email" }, emailStep: "code", codeAfterPassword: true }))).toEqual([
      "welcome",
      "email",
      "password",
      "code",
    ]);
  });

  it("puts the code straight over the email for an account without a password", () => {
    expect(signInSteps(state({ view: { name: "email" }, emailStep: "code" }))).toEqual(["welcome", "email", "code"]);
  });

  it("stacks create account over whichever screen opened it", () => {
    expect(signInSteps(state({ view: { name: "create-account", from: "welcome" } }))).toEqual([
      "welcome",
      "create-account",
    ]);
    expect(signInSteps(state({ view: { name: "create-account", from: "email" } }))).toEqual([
      "welcome",
      "email",
      "create-account",
    ]);
  });

  it("stacks the create-account code, then the verified account, over the form", () => {
    const from = { view: { name: "create-account", from: "welcome" } } as const;
    expect(signInSteps(state({ ...from, signUpStep: "code" }))).toEqual([
      "welcome",
      "create-account",
      "create-account-code",
    ]);
    expect(signInSteps(state({ ...from, signUpStep: "verified" }))).toEqual([
      "welcome",
      "create-account",
      "create-account-code",
      "email-verified",
    ]);
  });

  it("shows the blocked screens over the welcome screen they go back to", () => {
    expect(signInSteps(state({ view: { name: "finish-on-web" } }))).toEqual(["welcome", "finish-on-web"]);
    expect(signInSteps(state({ view: { name: "sign-ups-paused" } }))).toEqual(["welcome", "sign-ups-paused"]);
  });
});

describe("stepHasBack", () => {
  it("has no way back from the welcome screen or from a verified account that is signing in", () => {
    expect(stepHasBack("welcome")).toBe(false);
    expect(stepHasBack("email-verified")).toBe(false);
  });

  it("has a way back from every other step", () => {
    for (const step of [
      "email",
      "password",
      "code",
      "create-account",
      "create-account-code",
      "finish-on-web",
      "sign-ups-paused",
    ] as const) {
      expect(stepHasBack(step)).toBe(true);
    }
  });
});
