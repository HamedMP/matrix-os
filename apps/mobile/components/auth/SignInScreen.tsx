import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler } from "react-native";
import { useRouter } from "expo-router";
import { useAuth, useSSO } from "@clerk/clerk-expo";
import * as WebBrowser from "expo-web-browser";

import { assertNativeCallbackTarget, mobileSsoRedirectUri } from "@/lib/native-callback-target";
import { describeSignInFailure } from "@/lib/clerk-sign-in";
import { AccountSetupError, completePendingSignUp, isSignUpsPausedError } from "@/lib/clerk-sign-up";
import { useAppleSignIn } from "@/lib/use-apple-sign-in";
import { SignInStepError, useEmailSignIn } from "@/lib/use-email-sign-in";
import {
  HOSTED_GATEWAY_URL,
  getSelectedGatewayConnection,
  normalizeGatewayUrl,
  saveSelectedGatewayUrl,
} from "@/lib/storage";

import { CodeStepView } from "./CodeStepView";
import { EmailStepView, PasswordStepView } from "./EmailSteps";
import { FinishOnWebView, SignUpsPausedView } from "./SignUpBlockedViews";
import { WelcomeView, type WelcomeProvider } from "./WelcomeView";

WebBrowser.maybeCompleteAuthSession();

type OAuthStrategy = "oauth_google" | "oauth_github";

/** Which screen of the sign-in flow is showing. The email steps live in `useEmailSignIn`. */
type SignInView =
  | { name: "welcome" }
  | { name: "email" }
  | { name: "finish-on-web"; provider: string }
  | { name: "sign-ups-paused" };

const PROVIDER_NAMES: Record<WelcomeProvider, string> = { apple: "Apple", google: "Google", github: "GitHub" };

/** The MatrixOS sign-in surface -- rendered as the logged-out index route and
 * reused as-is at the standalone /sign-in route (e.g. post-sign-out redirects). */
export function SignInScreen() {
  const router = useRouter();
  const { isSignedIn } = useAuth();
  const { startSSOFlow } = useSSO();

  const [view, setView] = useState<SignInView>({ name: "welcome" });
  const [oauthProvider, setOAuthProvider] = useState<WelcomeProvider | null>(null);
  const [welcomeError, setWelcomeError] = useState<string | null>(null);
  // Not user-editable on this screen -- always the hosted cloud computer.
  // Restored from storage below only so Clerk calls persist whichever
  // gateway a self-hosted connection last selected.
  const [gatewayUrl, setGatewayUrl] = useState(HOSTED_GATEWAY_URL);
  const redirectedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    getSelectedGatewayConnection()
      .then((gateway) => {
        if (!cancelled) setGatewayUrl(gateway.url);
      })
      .catch((err: unknown) => {
        console.warn("[mobile] failed to load selected gateway", err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (isSignedIn && !redirectedRef.current) {
      redirectedRef.current = true;
      router.replace("/(drawer)" as never);
    }
  }, [isSignedIn, router]);

  const goToApps = useCallback(() => {
    setWelcomeError(null);
    redirectedRef.current = true;
    router.replace("/(drawer)" as never);
  }, [router]);

  // Persist the chosen computer before Clerk is involved, so a bad URL reports
  // its own message instead of being normalised as a sign-in failure.
  const prepareGateway = useCallback(async () => {
    let targetGatewayUrl: string;
    try {
      assertNativeCallbackTarget();
      targetGatewayUrl = normalizeGatewayUrl(gatewayUrl);
    } catch (err: unknown) {
      throw new SignInStepError(err instanceof Error ? err.message : "Enter a valid Matrix OS URL.");
    }
    await saveSelectedGatewayUrl(targetGatewayUrl);
    setGatewayUrl(targetGatewayUrl);
  }, [gatewayUrl]);

  /** Sends a failed provider sign-in to the screen that explains it. */
  const showProviderFailure = useCallback((provider: WelcomeProvider, message: string, error: unknown) => {
    if (isSignUpsPausedError(error)) {
      setView({ name: "sign-ups-paused" });
    } else if (error instanceof AccountSetupError && error.reason === "finish_on_web") {
      setView({ name: "finish-on-web", provider: PROVIDER_NAMES[provider] });
    } else {
      setWelcomeError(message);
    }
  }, []);

  const handleOAuthSignIn = useCallback(
    async (strategy: OAuthStrategy, provider: WelcomeProvider) => {
      setOAuthProvider(provider);
      setWelcomeError(null);
      try {
        const clerkOAuthRedirectUrl = mobileSsoRedirectUri(process.env.EXPO_PUBLIC_CLERK_OAUTH_REDIRECT_URL);
        const normalizedGatewayUrl = normalizeGatewayUrl(gatewayUrl);
        await saveSelectedGatewayUrl(normalizedGatewayUrl);
        setGatewayUrl(normalizedGatewayUrl);
        const { createdSessionId, setActive, signUp, authSessionResult } = await startSSOFlow({
          strategy,
          redirectUrl: clerkOAuthRedirectUrl,
        });
        // A first-time account comes back without a session until the sign-up's
        // requirements are filled in. Only a finished browser round trip counts:
        // a cancelled one may still hold an earlier attempt's pending sign-up.
        const sessionId =
          createdSessionId ??
          (authSessionResult?.type === "success" && signUp?.status === "missing_requirements"
            ? await completePendingSignUp(signUp)
            : null);
        if (sessionId && setActive) {
          await setActive({ session: sessionId });
          goToApps();
        }
      } catch (err: unknown) {
        console.warn(`[mobile] ${provider} sign-in failed:`, err);
        showProviderFailure(provider, describeSignInFailure(err, "Check the mobile OAuth redirect URL and try again."), err);
      } finally {
        setOAuthProvider(null);
      }
    },
    [gatewayUrl, goToApps, showProviderFailure, startSSOFlow],
  );

  const appleSignIn = useAppleSignIn({
    prepareGateway,
    onError: (message, error) => showProviderFailure("apple", message, error),
    onSuccess: goToApps,
  });

  const emailSignIn = useEmailSignIn({ prepareGateway, onSuccess: goToApps });
  const { back: emailBack, changeEmail } = emailSignIn;

  const backToWelcome = useCallback(() => {
    changeEmail();
    setView({ name: "welcome" });
  }, [changeEmail]);

  // Android's back button steps back through the flow, then leaves the
  // welcome screen to the system.
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (view.name === "welcome") return false;
      if (view.name === "email" && emailBack()) return true;
      backToWelcome();
      return true;
    });
    return () => subscription.remove();
  }, [backToWelcome, emailBack, view.name]);

  if (isSignedIn) {
    return null;
  }

  if (view.name === "finish-on-web") {
    return <FinishOnWebView provider={view.provider} onBack={backToWelcome} />;
  }

  if (view.name === "sign-ups-paused") {
    return <SignUpsPausedView onBack={backToWelcome} />;
  }

  if (view.name === "welcome") {
    return (
      <WelcomeView
        busyProvider={appleSignIn.signingIn ? "apple" : oauthProvider}
        error={welcomeError}
        onApple={() => void appleSignIn.signIn()}
        onGoogle={() => void handleOAuthSignIn("oauth_google", "google")}
        onGithub={() => void handleOAuthSignIn("oauth_github", "github")}
        onEmail={() => {
          setWelcomeError(null);
          setView({ name: "email" });
        }}
        onSelfHosted={() => router.push("/sign-in-computer" as never)}
      />
    );
  }

  if (emailSignIn.step === "password") {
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
  }

  if (emailSignIn.step === "code") {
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
          if (!emailSignIn.back()) backToWelcome();
        }}
      />
    );
  }

  return (
    <EmailStepView
      email={emailSignIn.email}
      onEmailChange={emailSignIn.setEmail}
      error={emailSignIn.emailError}
      busy={emailSignIn.busy !== null}
      onContinue={() => void emailSignIn.submitEmail()}
      onBack={backToWelcome}
    />
  );
}
