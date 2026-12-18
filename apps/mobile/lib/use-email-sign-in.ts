import { useCallback, useEffect, useRef, useState } from "react";
import { useSignIn } from "@clerk/clerk-expo";

import {
  CodeVerificationError,
  describeKnownSignInFailure,
  sendEmailCode,
  startEmailSignIn,
  submitEmailCode,
  submitPassword,
  type CodeErrorKind,
  type EmailCodeFactor,
  type SignInAttemptLike,
} from "./clerk-sign-in";
import { assertNativeCallbackTarget, NativeCallbackTargetError } from "./native-callback-target";

/**
 * Carries a message already resolved for the step that failed. `prepareGateway`
 * throws this to report its own copy instead of a generic sign-in failure.
 */
export class SignInStepError extends Error {}

export type EmailSignInStep = "email" | "password" | "code";

/** What the step is waiting on, if anything. */
export type EmailSignInBusy = "looking-up" | "signing-in" | "sending" | "verifying" | null;

export type CodeError = { message: string; kind: CodeErrorKind };

/** How long after a code is sent before another can be asked for. */
export const RESEND_COOLDOWN_SECONDS = 30;

type EmailSignInOptions = {
  /** Resolves the computer to sign in to, or throws with a message to show. */
  prepareGateway: () => Promise<void>;
  onSuccess: () => void;
};

export type EmailSignIn = {
  step: EmailSignInStep;
  email: string;
  setEmail: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  code: string;
  setCode: (value: string) => void;
  /** The address the code went to, as Clerk masks it. */
  codeSentTo: string | null;
  /** The account signs in with a password, so the password step sits under the code step. */
  hasPassword: boolean;
  emailError: string | null;
  passwordError: string | null;
  codeError: CodeError | null;
  busy: EmailSignInBusy;
  /** Seconds until a new code can be asked for; 0 once it can. */
  resendIn: number;
  submitEmail: () => Promise<void>;
  submitPassword: () => Promise<void>;
  /** Emails a code: from the password step, or a new one on the code step. */
  sendCode: () => Promise<void>;
  /** Verifies the code typed so far, or `code` when given. */
  verifyCode: (code?: string) => Promise<void>;
  /** Back to the email step, keeping the address. */
  changeEmail: () => void;
  /** One step back. False on the email step, where there is no step before. */
  back: () => boolean;
};

function messageFor(error: unknown, fallback: string): string {
  if (error instanceof SignInStepError || error instanceof NativeCallbackTargetError) return error.message;
  return describeKnownSignInFailure(error, fallback);
}

/**
 * Owns the email-first Clerk sign-in: look the account up, then sign in with
 * its password or with a code emailed to it. The screens only show its state.
 */
export function useEmailSignIn({ prepareGateway, onSuccess }: EmailSignInOptions): EmailSignIn {
  const { signIn, setActive, isLoaded } = useSignIn();
  const [step, setStep] = useState<EmailSignInStep>("email");
  const [email, setEmailValue] = useState("");
  const [password, setPasswordValue] = useState("");
  const [code, setCodeValue] = useState("");
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [hasPassword, setHasPassword] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [codeError, setCodeError] = useState<CodeError | null>(null);
  const [busy, setBusy] = useState<EmailSignInBusy>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  // Only read inside the handlers, so refs keep them out of the render path.
  const attemptRef = useRef<SignInAttemptLike | null>(null);
  const emailCodeRef = useRef<EmailCodeFactor | null>(null);
  // State updates are async, so a disabled button is not enough to stop a second
  // keyboard submit from starting an overlapping Clerk attempt.
  const inFlightRef = useRef(false);

  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const counting = step === "code" && resendIn > 0;

  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  const run = useCallback(async (kind: Exclude<EmailSignInBusy, null>, work: () => Promise<void>) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(kind);
    try {
      await work();
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  }, []);

  const emailCode = useCallback(async () => {
    const attempt = attemptRef.current;
    const factor = emailCodeRef.current;
    if (!attempt || !factor) {
      throw new SignInStepError("This account doesn’t use email codes. Enter your password instead.");
    }
    await sendEmailCode(attempt, factor);
    const sentAt = Date.now();
    setCodeSentTo(factor.safeIdentifier || email.trim().toLowerCase());
    setCodeValue("");
    setCodeError(null);
    setNow(sentAt);
    setResendAt(sentAt + RESEND_COOLDOWN_SECONDS * 1000);
    setStep("code");
  }, [email]);

  const submitEmail = useCallback(
    () =>
      run("looking-up", async () => {
        if (!isLoaded || !signIn) return;
        setEmailError(null);
        try {
          await prepareGateway();
          const { attempt, methods } = await startEmailSignIn(signIn, email);
          attemptRef.current = attempt;
          emailCodeRef.current = methods.emailCode;
          setHasPassword(methods.password);
          setPasswordValue("");
          setPasswordError(null);
          if (methods.password) {
            setStep("password");
            return;
          }
          setBusy("sending");
          await emailCode();
        } catch (error: unknown) {
          console.warn("[mobile] email sign-in lookup failed:", error);
          setEmailError(messageFor(error, "We couldn’t start sign-in. Try again in a moment."));
        }
      }),
    [email, emailCode, isLoaded, prepareGateway, run, signIn],
  );

  const activate = useCallback(
    async (sessionId: string, activationFailed: string) => {
      if (!setActive) throw new SignInStepError("We couldn’t start your session. Try again in a moment.");
      // The attempt is spent once it verifies; drop it before activating so a
      // failing setActive cannot leave a completed attempt to be retried.
      attemptRef.current = null;
      assertNativeCallbackTarget();
      try {
        await setActive({ session: sessionId });
      } catch (error: unknown) {
        console.warn("[mobile] session activation failed:", error);
        // The credentials were right, so asking for them again would send the
        // user in circles. Name the step that actually failed.
        throw new SignInStepError(activationFailed);
      }
      onSuccess();
    },
    [onSuccess, setActive],
  );

  const signInWithPassword = useCallback(
    () =>
      run("signing-in", async () => {
        const attempt = attemptRef.current;
        if (!attempt) return;
        setPasswordError(null);
        try {
          assertNativeCallbackTarget();
          await activate(
            await submitPassword(attempt, password),
            "We checked your password but could not start your session.",
          );
        } catch (error: unknown) {
          console.warn("[mobile] password sign-in failed:", error);
          setPasswordError(messageFor(error, "We couldn’t sign you in. Try again in a moment."));
        }
      }),
    [activate, password, run],
  );

  const sendCode = useCallback(
    () =>
      run("sending", async () => {
        try {
          assertNativeCallbackTarget();
          await emailCode();
        } catch (error: unknown) {
          console.warn("[mobile] email code request failed:", error);
          const message = messageFor(error, "We couldn’t send the code. Try again in a moment.");
          if (step === "password") setPasswordError(message);
          else setCodeError({ message, kind: "other" });
        }
      }),
    [emailCode, run, step],
  );

  const verifyCode = useCallback(
    (typed?: string) =>
      run("verifying", async () => {
        const attempt = attemptRef.current;
        if (!attempt) return;
        if (codeError && (codeError.kind === "locked" || codeError.kind === "expired")) return;
        setCodeError(null);
        try {
          assertNativeCallbackTarget();
          await activate(
            await submitEmailCode(attempt, typed ?? code),
            "We verified the code but could not start your session.",
          );
        } catch (error: unknown) {
          console.warn("[mobile] email code verification failed:", error);
          setCodeError(
            error instanceof CodeVerificationError
              ? { message: error.message, kind: error.kind }
              : { message: messageFor(error, "Sign-in did not complete. Try again in a moment."), kind: "other" },
          );
        }
      }),
    [activate, code, codeError, run],
  );

  const setEmail = useCallback((value: string) => {
    setEmailValue(value);
    setEmailError(null);
  }, []);

  const setPassword = useCallback((value: string) => {
    setPasswordValue(value);
    setPasswordError(null);
  }, []);

  const setCode = useCallback((value: string) => {
    setCodeValue(value);
    // A wrong code can be retyped; an expired code or a lockout cannot be.
    setCodeError((current) => (current && (current.kind === "locked" || current.kind === "expired") ? current : null));
  }, []);

  const changeEmail = useCallback(() => {
    attemptRef.current = null;
    emailCodeRef.current = null;
    setHasPassword(false);
    setCodeSentTo(null);
    setCodeValue("");
    setCodeError(null);
    setPasswordValue("");
    setPasswordError(null);
    setResendAt(0);
    setStep("email");
  }, []);

  const back = useCallback(() => {
    if (step === "email") return false;
    if (step === "code" && hasPassword) {
      setCodeValue("");
      setCodeError(null);
      setStep("password");
      return true;
    }
    changeEmail();
    return true;
  }, [changeEmail, hasPassword, step]);

  return {
    step,
    email,
    setEmail,
    password,
    setPassword,
    code,
    setCode,
    codeSentTo,
    hasPassword,
    emailError,
    passwordError,
    codeError,
    busy,
    resendIn,
    submitEmail,
    submitPassword: signInWithPassword,
    sendCode,
    verifyCode,
    changeEmail,
    back,
  };
}
