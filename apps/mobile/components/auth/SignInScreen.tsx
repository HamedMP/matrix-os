import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { BackHandler } from "react-native";
import { useRouter } from "expo-router";
import { useAuth, useSSO } from "@clerk/clerk-expo";
import * as WebBrowser from "expo-web-browser";

import { assertNativeCallbackTarget, mobileSsoRedirectUri } from "@/lib/native-callback-target";
import { describeSignInFailure } from "@/lib/clerk-sign-in";
import { AccountSetupError, completePendingSignUp, isSignUpsPausedError } from "@/lib/clerk-sign-up";
import { useAppleSignIn } from "@/lib/use-apple-sign-in";
import { SignInStepError, useEmailSignIn } from "@/lib/use-email-sign-in";
import { useEmailSignUp, type SignUpBlocked } from "@/lib/use-email-sign-up";
import { signInSteps, type SignInView } from "@/lib/sign-in-steps";
import {
  HOSTED_GATEWAY_URL,
  getSelectedGatewayConnection,
  normalizeGatewayUrl,
  saveSelectedGatewayUrl,
} from "@/lib/storage";

import { AuthStepStack } from "./AuthStepStack";
import { SignInStepContent } from "./SignInStepContent";
import type { WelcomeProvider, WelcomeViewProps } from "./WelcomeView";

WebBrowser.maybeCompleteAuthSession();

type OAuthStrategy = "oauth_google" | "oauth_github";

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

  // A new session goes through the index route, not straight into the app:
  // its setup check opens the app for an account with a ready computer and
  // shows the setup screen to one without, such as an account made just now.
  useEffect(() => {
    if (isSignedIn && !redirectedRef.current) {
      redirectedRef.current = true;
      router.replace("/" as never);
    }
  }, [isSignedIn, router]);

  const afterSignIn = useCallback(() => {
    setWelcomeError(null);
    redirectedRef.current = true;
    router.replace("/" as never);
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
          afterSignIn();
        }
      } catch (err: unknown) {
        console.warn(`[mobile] ${provider} sign-in failed:`, err);
        showProviderFailure(provider, describeSignInFailure(err, "Check the mobile OAuth redirect URL and try again."), err);
      } finally {
        setOAuthProvider(null);
      }
    },
    [afterSignIn, gatewayUrl, showProviderFailure, startSSOFlow],
  );

  const appleSignIn = useAppleSignIn({
    prepareGateway,
    onError: (message, error) => showProviderFailure("apple", message, error),
    onSuccess: afterSignIn,
  });

  const emailSignIn = useEmailSignIn({ prepareGateway, onSuccess: afterSignIn });
  const { back: emailBack, changeEmail, setEmail: setSignInEmail } = emailSignIn;

  const showSignUpBlocked = useCallback((reason: SignUpBlocked) => {
    setView(reason === "sign_ups_paused" ? { name: "sign-ups-paused" } : { name: "finish-on-web" });
  }, []);

  const emailSignUp = useEmailSignUp({ prepareGateway, onSuccess: afterSignIn, onBlocked: showSignUpBlocked });
  const { start: startSignUp, step: signUpStep, editForm } = emailSignUp;

  const backToWelcome = useCallback(() => {
    changeEmail();
    setView({ name: "welcome" });
  }, [changeEmail]);

  const openCreateAccount = useCallback(
    (from: "welcome" | "email", email: string) => {
      setWelcomeError(null);
      startSignUp(email);
      setView({ name: "create-account", from });
    },
    [startSignUp],
  );

  /** Signs in with the email typed on the create-account form. */
  const signInInstead = useCallback(
    (email: string) => {
      changeEmail();
      setSignInEmail(email);
      setView({ name: "email" });
    },
    [changeEmail, setSignInEmail],
  );

  const leaveCreateAccount = useCallback(
    (from: "welcome" | "email") => {
      if (from === "email") setView({ name: "email" });
      else backToWelcome();
    },
    [backToWelcome],
  );

  /** One step back through the flow. False on the welcome screen, which has none. */
  const stepBack = (): boolean => {
    if (view.name === "welcome") return false;
    if (view.name === "email" && emailBack()) return true;
    if (view.name === "create-account") {
      if (signUpStep === "code") editForm();
      else leaveCreateAccount(view.from);
      return true;
    }
    backToWelcome();
    return true;
  };

  // Android's back button steps back through the flow, then leaves the
  // welcome screen to the system.
  const onHardwareBack = useEffectEvent((): boolean => stepBack());

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => onHardwareBack());
    return () => subscription.remove();
  }, []);

  if (isSignedIn) {
    return null;
  }

  const steps = signInSteps({
    view,
    emailStep: emailSignIn.step,
    codeAfterPassword: emailSignIn.hasPassword,
    signUpStep,
  });

  const welcome: WelcomeViewProps = {
    busyProvider: appleSignIn.signingIn ? "apple" : oauthProvider,
    error: welcomeError,
    onApple: () => void appleSignIn.signIn(),
    onGoogle: () => void handleOAuthSignIn("oauth_google", "google"),
    onGithub: () => void handleOAuthSignIn("oauth_github", "github"),
    onEmail: () => {
      setWelcomeError(null);
      setView({ name: "email" });
    },
    onSelfHosted: () => router.push("/sign-in-computer" as never),
    onCreateAccount: () => openCreateAccount("welcome", ""),
  };

  return (
    <AuthStepStack
      steps={steps.map((step) => ({
        step,
        content: (
          <SignInStepContent
            step={step}
            view={view}
            welcome={welcome}
            emailSignIn={emailSignIn}
            emailSignUp={emailSignUp}
            onBackToWelcome={backToWelcome}
            onCreateAccount={openCreateAccount}
            onSignInInstead={signInInstead}
            onLeaveCreateAccount={leaveCreateAccount}
          />
        ),
      }))}
      onSwipeBack={(step) => {
        // Only the step on top can be swiped away; anything else is a late
        // event for a step a button already closed.
        if (step === steps.at(-1)) stepBack();
      }}
    />
  );
}
