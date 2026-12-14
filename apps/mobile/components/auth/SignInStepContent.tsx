import type { SignInStep, SignInView } from "@/lib/sign-in-steps";
import type { EmailSignIn } from "@/lib/use-email-sign-in";
import type { EmailSignUp } from "@/lib/use-email-sign-up";

import { CodeStepView } from "./CodeStepView";
import { CreateAccountView, EmailVerifiedView } from "./CreateAccountView";
import { EmailStepView, PasswordStepView } from "./EmailSteps";
import { FinishOnWebView, SignUpsPausedView } from "./SignUpBlockedViews";
import { WelcomeView, type WelcomeViewProps } from "./WelcomeView";

type OpenedFrom = "welcome" | "email";

export interface SignInStepContentProps {
  step: SignInStep;
  view: SignInView;
  welcome: WelcomeViewProps;
  emailSignIn: EmailSignIn;
  emailSignUp: EmailSignUp;
  onBackToWelcome: () => void;
  onCreateAccount: (from: OpenedFrom, email: string) => void;
  /** Leaves create account for sign in, with the email typed there. */
  onSignInInstead: (email: string) => void;
  onLeaveCreateAccount: (from: OpenedFrom) => void;
}

/** What one step of the sign-in flow shows, drawn from the flow's state. */
export function SignInStepContent({
  step,
  view,
  welcome,
  emailSignIn,
  emailSignUp,
  onBackToWelcome,
  onCreateAccount,
  onSignInInstead,
  onLeaveCreateAccount,
}: SignInStepContentProps) {
  switch (step) {
    case "welcome":
      return <WelcomeView {...welcome} />;
    case "email":
      return (
        <EmailStepView
          email={emailSignIn.email}
          onEmailChange={emailSignIn.setEmail}
          error={emailSignIn.emailError}
          busy={emailSignIn.busy !== null}
          onContinue={() => void emailSignIn.submitEmail()}
          onBack={onBackToWelcome}
          onCreateAccount={() => onCreateAccount("email", emailSignIn.email)}
        />
      );
    case "password":
      return (
        <PasswordStepView
          email={emailSignIn.email.trim().toLowerCase()}
          password={emailSignIn.password}
          onPasswordChange={emailSignIn.setPassword}
          error={emailSignIn.passwordError}
          signingIn={emailSignIn.busy === "signing-in"}
          sendingCode={emailSignIn.busy === "sending"}
          onSignIn={() => void emailSignIn.submitPassword()}
          onEmailCode={() => void emailSignIn.sendCode()}
          onChangeEmail={emailSignIn.changeEmail}
          onBack={emailSignIn.changeEmail}
        />
      );
    case "code":
      return (
        <CodeStepView
          sentTo={emailSignIn.codeSentTo ?? emailSignIn.email}
          code={emailSignIn.code}
          onCodeChange={emailSignIn.setCode}
          error={emailSignIn.codeError}
          verifying={emailSignIn.busy === "verifying"}
          sending={emailSignIn.busy === "sending"}
          resendIn={emailSignIn.resendIn}
          onVerify={(code) => void emailSignIn.verifyCode(code)}
          onResend={() => void emailSignIn.sendCode()}
          onUseDifferentEmail={emailSignIn.changeEmail}
          onBack={() => {
            if (!emailSignIn.back()) onBackToWelcome();
          }}
        />
      );
    // 2.1 to 2.4: the create-account form, its emailed code, and a verified
    // account that did not sign in.
    case "create-account":
      return (
        <CreateAccountView
          email={emailSignUp.email}
          onEmailChange={emailSignUp.setEmail}
          emailError={emailSignUp.emailError}
          username={emailSignUp.username}
          onUsernameChange={emailSignUp.setUsername}
          usernameError={emailSignUp.usernameError}
          formError={emailSignUp.formError}
          creating={emailSignUp.busy === "creating"}
          onCreate={() => void emailSignUp.createAccount()}
          onSignIn={() => onSignInInstead(emailSignUp.email.trim())}
          onBack={() => onLeaveCreateAccount(view.name === "create-account" ? view.from : "welcome")}
        />
      );
    case "create-account-code":
      return (
        <CodeStepView
          testID="create-account-code"
          title="Verify your email"
          verifyLabel="Verify and create account"
          sentTo={emailSignUp.email.trim().toLowerCase()}
          code={emailSignUp.code}
          onCodeChange={emailSignUp.setCode}
          error={emailSignUp.codeError}
          verifying={emailSignUp.busy === "verifying"}
          sending={emailSignUp.busy === "sending"}
          resendIn={emailSignUp.resendIn}
          onVerify={(code) => void emailSignUp.verifyCode(code)}
          onResend={() => void emailSignUp.resendCode()}
          onUseDifferentEmail={emailSignUp.editForm}
          onBack={emailSignUp.editForm}
        />
      );
    case "email-verified":
      return (
        <EmailVerifiedView retrying={emailSignUp.busy === "activating"} onRetry={() => void emailSignUp.retrySignIn()} />
      );
    case "finish-on-web":
      return (
        <FinishOnWebView provider={view.name === "finish-on-web" ? view.provider : undefined} onBack={onBackToWelcome} />
      );
    case "sign-ups-paused":
      return <SignUpsPausedView onBack={onBackToWelcome} />;
  }
}
