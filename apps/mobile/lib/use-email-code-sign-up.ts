import { useCallback, useEffect, useRef, useState } from "react";
import { useSignIn, useSignUp } from "@clerk/clerk-expo";
import {
  describeKnownClerkError,
  describeKnownSignInFailure,
  EmailCodeSignInError,
  hasClerkErrorCode,
  isLikelyEmail,
  isValidVerificationCode,
  normalizeSignInIdentifier,
  requestEmailCode,
  stripCodeSpacing,
  submitEmailCode,
} from "./clerk-sign-in";
import { completePendingSignUp } from "./clerk-sign-up";
import { assertNativeCallbackTarget, NativeCallbackTargetError } from "./native-callback-target";
import { HOSTED_GATEWAY_URL, saveSelectedGatewayUrl } from "./storage";

const RESEND_DELAY_MS = 30_000;
const SEND_ERROR = "We could not send a code. Try again in a moment.";
const CODE_ERROR = "That code is wrong or expired. Check it or resend a new code.";
const ACTIVATION_ERROR = "Your email is verified. Try again to continue.";
const WRONG_CODE_ERRORS = ["form_code_incorrect", "verification_expired", "verification_failed"];

function describeVerificationError(error: unknown, fallback: string): string {
  if (WRONG_CODE_ERRORS.some((code) => hasClerkErrorCode(error, code))) return CODE_ERROR;
  return describeKnownClerkError(error, fallback);
}

type CodeAttempt = {
  kind: "sign-up" | "sign-in";
  address: string;
  resend: () => Promise<unknown>;
  verify: (code: string) => Promise<() => Promise<string>>;
};

export function useEmailCodeSignUp(initialEmail: string, onSuccess: () => void) {
  const { signUp, setActive, isLoaded: signUpLoaded } = useSignUp();
  const { signIn, isLoaded: signInLoaded } = useSignIn();
  const ready = Boolean(signUpLoaded && signInLoaded && signUp && signIn && setActive);
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState("");
  const [attempt, setAttempt] = useState<CodeAttempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [verified, setVerified] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const finishRef = useRef<(() => Promise<string>) | null>(null);
  const sessionRef = useRef<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!cooldownUntil) return;
    const timer = setInterval(() => {
      const seconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
      setRemainingSeconds(seconds);
      if (seconds === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownUntil]);

  async function sendCode() {
    if (!ready || !signUp || !signIn || inFlight.current || finishRef.current) return;
    if (attempt ? Date.now() < cooldownUntil : !isLikelyEmail(email)) return;
    inFlight.current = true;
    setBusy("send");
    setError(null);
    try {
      assertNativeCallbackTarget();
      if (attempt) {
        await attempt.resend();
      } else {
        const address = normalizeSignInIdentifier(email);
        // The only identifier submitted here is the email. A duplicate error
        // therefore means sign in to that account, rather than retry a username.
        const pending = await signUp.create({ emailAddress: address }).catch((err: unknown) => {
          if (hasClerkErrorCode(err, "form_identifier_exists")) return null;
          throw err;
        });
        if (pending) {
          const send = () => pending.prepareEmailAddressVerification({ strategy: "email_code" });
          await send();
          if (!mounted.current) return;
          setAttempt({
            kind: "sign-up", address, resend: send,
            verify: async (value) => {
              const result = await pending.attemptEmailAddressVerification({ code: stripCodeSpacing(value) });
              if (result.unverifiedFields?.includes("email_address")) throw new EmailCodeSignInError(CODE_ERROR);
              return () => completePendingSignUp(result);
            },
          });
        } else {
          // A resend on this path starts a fresh sign-in challenge, using the
          // same verified account factor as the normal email sign-in screen.
          let existing = await requestEmailCode(signIn, address, describeKnownClerkError);
          if (!mounted.current) return;
          setAttempt({
            kind: "sign-in", address: existing.maskedIdentifier,
            resend: async () => { existing = await requestEmailCode(signIn, address, describeKnownClerkError); },
            verify: async (value) => {
              const session = await submitEmailCode(existing.attempt, value, describeVerificationError);
              return () => Promise.resolve(session);
            },
          });
        }
      }
      if (!mounted.current) return;
      setCode("");
      setCooldownUntil(Date.now() + RESEND_DELAY_MS);
      setRemainingSeconds(RESEND_DELAY_MS / 1000);
    } catch (err: unknown) {
      console.warn("[mobile] signup code request failed", err instanceof Error ? err.name : typeof err);
      if (mounted.current) setError(err instanceof NativeCallbackTargetError ? err.message : describeKnownSignInFailure(err, SEND_ERROR));
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  async function verifyCode() {
    if (!attempt || !setActive || inFlight.current || (!finishRef.current && !isValidVerificationCode(code))) return;
    inFlight.current = true;
    setBusy("verify");
    setError(null);
    try {
      assertNativeCallbackTarget();
      if (!finishRef.current) {
        finishRef.current = await attempt.verify(code);
        if (!mounted.current) return;
        setVerified(true);
      }
      assertNativeCallbackTarget();
      sessionRef.current ??= await finishRef.current();
      if (!mounted.current) return;
      assertNativeCallbackTarget();
      await saveSelectedGatewayUrl(HOSTED_GATEWAY_URL);
      if (!mounted.current) return;
      assertNativeCallbackTarget();
      await setActive({ session: sessionRef.current });
      if (mounted.current) onSuccess();
    } catch (err: unknown) {
      console.warn("[mobile] signup verification failed", err instanceof Error ? err.name : typeof err);
      if (!mounted.current) return;
      const fallback = finishRef.current ? ACTIVATION_ERROR : "We could not check the code. Try again in a moment.";
      setError(err instanceof NativeCallbackTargetError ? err.message : describeVerificationError(err, describeKnownSignInFailure(err, fallback)));
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  const resetEmail = useCallback(() => {
    if (inFlight.current) return;
    finishRef.current = null;
    sessionRef.current = null;
    setAttempt(null);
    setCode("");
    setCooldownUntil(0);
    setRemainingSeconds(0);
    setVerified(false);
    setError(null);
  }, []);

  return {
    ready, email, code, attempt, error, busy, verified, remainingSeconds,
    sendCode, verifyCode, useDifferentEmail: resetEmail,
    changeEmail: (value: string) => { setEmail(value); setError(null); },
    changeCode: (value: string) => { setCode(value); setError(null); },
  };
}
