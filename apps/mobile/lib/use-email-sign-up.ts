import { useCallback, useEffect, useRef, useState } from "react";
import { useSignUp } from "@clerk/clerk-expo";

import {
  SignUpFieldError,
  createEmailAccount,
  sendSignUpCode,
  usernameFromEmail,
  verifySignUpCode,
  type EmailSignUpLike,
} from "./clerk-email-sign-up";
import { CodeVerificationError, describeKnownSignInFailure } from "./clerk-sign-in";
import { AccountSetupError } from "./clerk-sign-up";
import { assertNativeCallbackTarget, NativeCallbackTargetError } from "./native-callback-target";
import { RESEND_COOLDOWN_SECONDS, SignInStepError, type CodeError } from "./use-email-sign-in";

/** The form, the emailed code, or a verified account whose session did not start. */
export type EmailSignUpStep = "form" | "code" | "verified";

export type EmailSignUpBusy = "creating" | "sending" | "verifying" | "activating" | null;

/** Why the app cannot create this account itself. */
export type SignUpBlocked = "sign_ups_paused" | "finish_on_web";

export type EmailFieldError = { message: string; hasAccount: boolean };

type EmailSignUpOptions = {
  /** Resolves the computer to sign in to, or throws with a message to show. */
  prepareGateway: () => Promise<void>;
  onSuccess: () => void;
  onBlocked: (reason: SignUpBlocked) => void;
};

export type EmailSignUp = {
  step: EmailSignUpStep;
  email: string;
  setEmail: (value: string) => void;
  username: string;
  setUsername: (value: string) => void;
  emailError: EmailFieldError | null;
  usernameError: string | null;
  /** A failure that belongs to no one field. */
  formError: string | null;
  code: string;
  setCode: (value: string) => void;
  codeError: CodeError | null;
  busy: EmailSignUpBusy;
  resendIn: number;
  /** Starts a fresh form, with the email already typed elsewhere. */
  start: (email: string) => void;
  createAccount: () => Promise<void>;
  resendCode: () => Promise<void>;
  verifyCode: (code?: string) => Promise<void>;
  /** Starts the verified account's session again, without a new code. */
  retrySignIn: () => Promise<void>;
  /** Back to the form from the code, keeping what was typed. */
  editForm: () => void;
};

const SEND_FAILED = "We couldn’t send the code. Try again in a moment.";
const START_FAILED = "We couldn’t sign you in. Try again in a moment.";

function messageFor(error: unknown, fallback: string): string {
  if (error instanceof SignInStepError || error instanceof NativeCallbackTargetError) return error.message;
  return describeKnownSignInFailure(error, fallback);
}

function blockedReason(error: unknown): SignUpBlocked | null {
  if (!(error instanceof AccountSetupError)) return null;
  return error.reason === "failed" ? null : error.reason;
}

/**
 * Owns the email sign-up: create the account with the chosen username, verify
 * the address with an emailed code, then start the session. The screens only
 * show its state.
 */
export function useEmailSignUp({ prepareGateway, onSuccess, onBlocked }: EmailSignUpOptions): EmailSignUp {
  const { signUp, setActive, isLoaded } = useSignUp();
  const [step, setStep] = useState<EmailSignUpStep>("form");
  const [email, setEmailValue] = useState("");
  const [username, setUsernameValue] = useState("");
  const [emailError, setEmailError] = useState<EmailFieldError | null>(null);
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [code, setCodeValue] = useState("");
  const [codeError, setCodeError] = useState<CodeError | null>(null);
  const [busy, setBusy] = useState<EmailSignUpBusy>(null);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  // The username follows the email until the user changes it.
  const usernameEditedRef = useRef(false);
  const pendingRef = useRef<{ signUp: EmailSignUpLike; key: string } | null>(null);
  const sessionRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);

  const resendIn = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const counting = step === "code" && resendIn > 0;

  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  const run = useCallback(async (kind: Exclude<EmailSignUpBusy, null>, work: () => Promise<void>) => {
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

  const codeSent = useCallback(() => {
    const sentAt = Date.now();
    setCodeValue("");
    setCodeError(null);
    setNow(sentAt);
    setResendAt(sentAt + RESEND_COOLDOWN_SECONDS * 1000);
    setStep("code");
  }, []);

  const activate = useCallback(async () => {
    const session = sessionRef.current;
    if (!session || !setActive) throw new SignInStepError(START_FAILED);
    assertNativeCallbackTarget();
    try {
      await setActive({ session });
    } catch (error: unknown) {
      console.warn("[mobile] new account session activation failed:", error);
      // The account exists and its address is verified, so the code was fine.
      setStep("verified");
      return;
    }
    onSuccess();
  }, [onSuccess, setActive]);

  const createAccount = useCallback(
    () =>
      run("creating", async () => {
        if (!isLoaded || !signUp) return;
        setEmailError(null);
        setUsernameError(null);
        setFormError(null);
        const key = `${email.trim().toLowerCase()}\n${username}`;
        try {
          await prepareGateway();
          // A retry after the code failed to send reuses the account it made.
          if (pendingRef.current?.key !== key) {
            const created = await createEmailAccount(signUp, { email, username });
            pendingRef.current = { signUp: created, key };
          }
          await sendSignUpCode(pendingRef.current.signUp);
          codeSent();
        } catch (error: unknown) {
          console.warn("[mobile] email sign-up failed:", error);
          if (error instanceof SignUpFieldError) {
            if (error.field === "email") setEmailError({ message: error.message, hasAccount: error.reason === "exists" });
            else setUsernameError(error.message);
            return;
          }
          const blocked = blockedReason(error);
          if (blocked) {
            onBlocked(blocked);
            return;
          }
          setFormError(messageFor(error, "We couldn’t create your account. Try again in a moment."));
        }
      }),
    [codeSent, email, isLoaded, onBlocked, prepareGateway, run, signUp, username],
  );

  const resendCode = useCallback(
    () =>
      run("sending", async () => {
        const pending = pendingRef.current;
        if (!pending) return;
        try {
          assertNativeCallbackTarget();
          await sendSignUpCode(pending.signUp);
          codeSent();
        } catch (error: unknown) {
          console.warn("[mobile] sign-up code resend failed:", error);
          setCodeError({ message: messageFor(error, SEND_FAILED), kind: "other" });
        }
      }),
    [codeSent, run],
  );

  const verifyCode = useCallback(
    (typed?: string) =>
      run("verifying", async () => {
        const pending = pendingRef.current;
        if (!pending) return;
        if (codeError && (codeError.kind === "locked" || codeError.kind === "expired")) return;
        setCodeError(null);
        try {
          assertNativeCallbackTarget();
          sessionRef.current = await verifySignUpCode(pending.signUp, typed ?? code);
          pendingRef.current = null;
          await activate();
        } catch (error: unknown) {
          console.warn("[mobile] sign-up code verification failed:", error);
          const blocked = blockedReason(error);
          if (blocked) {
            onBlocked(blocked);
            return;
          }
          setCodeError(
            error instanceof CodeVerificationError
              ? { message: error.message, kind: error.kind }
              : { message: messageFor(error, "That code didn’t work. Send a new one and try again."), kind: "other" },
          );
        }
      }),
    [activate, code, codeError, onBlocked, run],
  );

  const retrySignIn = useCallback(
    () =>
      run("activating", async () => {
        try {
          await activate();
        } catch (error: unknown) {
          console.warn("[mobile] new account sign-in retry failed:", error);
          setStep("verified");
        }
      }),
    [activate, run],
  );

  const setEmail = useCallback((value: string) => {
    setEmailValue(value);
    setEmailError(null);
    setFormError(null);
    if (!usernameEditedRef.current) {
      setUsernameValue(usernameFromEmail(value));
      setUsernameError(null);
    }
  }, []);

  const setUsername = useCallback((value: string) => {
    usernameEditedRef.current = true;
    setUsernameValue(value.toLowerCase());
    setUsernameError(null);
    setFormError(null);
  }, []);

  const setCode = useCallback((value: string) => {
    setCodeValue(value);
    setCodeError((current) => (current && (current.kind === "locked" || current.kind === "expired") ? current : null));
  }, []);

  const editForm = useCallback(() => {
    setCodeValue("");
    setCodeError(null);
    setResendAt(0);
    setStep("form");
  }, []);

  const start = useCallback(
    (initialEmail: string) => {
      usernameEditedRef.current = false;
      pendingRef.current = null;
      sessionRef.current = null;
      setUsernameValue("");
      setEmail(initialEmail);
      editForm();
    },
    [editForm, setEmail],
  );

  return {
    step,
    email,
    setEmail,
    username,
    setUsername,
    emailError,
    usernameError,
    formError,
    code,
    setCode,
    codeError,
    busy,
    resendIn,
    start,
    createAccount,
    resendCode,
    verifyCode,
    retrySignIn,
    editForm,
  };
}
