import type { EmailSignInStep } from "./use-email-sign-in";
import type { EmailSignUpStep } from "./use-email-sign-up";

/**
 * Which part of the sign-in flow is open. The email steps live in
 * `useEmailSignIn`, the create-account steps in `useEmailSignUp`.
 */
export type SignInView =
  | { name: "welcome" }
  | { name: "email" }
  | { name: "create-account"; from: "welcome" | "email" }
  | { name: "finish-on-web"; provider?: string }
  | { name: "sign-ups-paused" };

/** One screen of the sign-in flow, as it sits on the native stack. */
export type SignInStep =
  | "welcome"
  | "email"
  | "password"
  | "code"
  | "create-account"
  | "create-account-code"
  | "email-verified"
  | "finish-on-web"
  | "sign-ups-paused";

export interface SignInStepsState {
  view: SignInView;
  emailStep: EmailSignInStep;
  /** The code was asked for from the password step, which stays under it. */
  codeAfterPassword: boolean;
  signUpStep: EmailSignUpStep;
}

/**
 * The screens the user has walked through to reach the current one, welcome
 * first. The sign-in screen pushes them onto a native stack, so going back
 * from the last one (a back button, Android's back, an edge swipe on iOS)
 * always lands on the one before it.
 */
export function signInSteps({ view, emailStep, codeAfterPassword, signUpStep }: SignInStepsState): SignInStep[] {
  switch (view.name) {
    case "welcome":
      return ["welcome"];
    case "finish-on-web":
    case "sign-ups-paused":
      return ["welcome", view.name];
    case "email":
      if (emailStep === "password") return ["welcome", "email", "password"];
      if (emailStep === "code") {
        return codeAfterPassword ? ["welcome", "email", "password", "code"] : ["welcome", "email", "code"];
      }
      return ["welcome", "email"];
    case "create-account": {
      const opened: SignInStep[] = view.from === "email" ? ["welcome", "email"] : ["welcome"];
      if (signUpStep === "verified") return [...opened, "create-account", "create-account-code", "email-verified"];
      if (signUpStep === "code") return [...opened, "create-account", "create-account-code"];
      return [...opened, "create-account"];
    }
  }
}

/**
 * False where there is nowhere to go back to: the first screen, and a verified
 * account that is still signing in, whose code is already spent.
 */
export function stepHasBack(step: SignInStep): boolean {
  return step !== "welcome" && step !== "email-verified";
}
