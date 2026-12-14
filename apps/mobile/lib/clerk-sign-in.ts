/**
 * Email-first sign-in against Clerk: look the account up by its email, then
 * sign in with its password or with a code emailed to it.
 *
 * Which factors an account can use is decided per account, not per instance:
 * Clerk returns `password` in `supportedFirstFactors` only for accounts that
 * have one, and OAuth-only accounts get `email_code` instead. So the lookup
 * comes first and decides which step follows. These helpers stay free of React
 * and of `@clerk/clerk-expo` imports so the branching stays unit testable.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const CODE_LENGTH = 6;
const CODE_PATTERN = new RegExp(`^\\d{${CODE_LENGTH}}$`);

export type FirstFactorLike = {
  strategy: string;
  emailAddressId?: string | null;
  safeIdentifier?: string | null;
};

export type EmailCodeFactor = {
  strategy: "email_code";
  emailAddressId: string;
  safeIdentifier?: string | null;
};

export type SignInAttemptLike = {
  status?: string | null;
  createdSessionId?: string | null;
  supportedFirstFactors?: FirstFactorLike[] | null;
  prepareFirstFactor: (params: {
    strategy: "email_code";
    emailAddressId: string;
  }) => Promise<unknown>;
  attemptFirstFactor: (
    params: { strategy: "email_code"; code: string } | { strategy: "password"; password: string },
  ) => Promise<SignInAttemptLike>;
};

export type SignInResourceLike = {
  create: (params: { identifier: string }) => Promise<SignInAttemptLike>;
};

/** How an account can sign in, from Clerk's answer to the email lookup. */
export type SignInMethods = {
  password: boolean;
  emailCode: EmailCodeFactor | null;
};

export const TOO_MANY_ATTEMPTS = "Too many attempts. Wait a few minutes, then try again.";
const INCOMPLETE_SIGN_IN = "Sign-in could not be completed on this device. Continue in the browser instead.";

/** A message that is safe to render to the user. */
export class EmailCodeSignInError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailCodeSignInError";
  }
}

/** No account uses the email that was typed. */
export class AccountNotFoundError extends EmailCodeSignInError {
  constructor() {
    super("We couldn’t find an account with that email.");
    this.name = "AccountNotFoundError";
  }
}

/** The password was wrong; the account can still be signed in with a code. */
export class WrongPasswordError extends EmailCodeSignInError {
  constructor() {
    super("That password isn’t right. Try again or email yourself a code.");
    this.name = "WrongPasswordError";
  }
}

/**
 * Why a code was refused. `wrong` can be retyped, `expired` needs a new code,
 * `locked` needs a wait, and `other` is anything else.
 */
export type CodeErrorKind = "wrong" | "expired" | "locked" | "other";

export class CodeVerificationError extends EmailCodeSignInError {
  readonly kind: CodeErrorKind;

  constructor(message: string, kind: CodeErrorKind) {
    super(message);
    this.name = "CodeVerificationError";
    this.kind = kind;
  }
}

/**
 * Resolves any sign-in failure to user-safe copy. Errors raised by this module
 * already carry such copy; anything else (a Clerk error thrown by `setActive`,
 * a storage write failure) goes through the Clerk-aware normaliser.
 */
export function describeSignInFailure(error: unknown, fallback: string): string {
  if (error instanceof EmailCodeSignInError) return error.message;
  return describeClerkError(error, fallback);
}

export function normalizeSignInIdentifier(raw: string): string {
  const trimmed = raw.trim();
  // Usernames are case sensitive in Clerk; email addresses are not, and iOS
  // keyboards capitalise the first letter of a typed address.
  return trimmed.includes("@") ? trimmed.toLowerCase() : trimmed;
}

export function isLikelyEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

export function isValidVerificationCode(code: string): boolean {
  return CODE_PATTERN.test(stripCodeSpacing(code));
}

/** Longest raw input that can still contain a valid code, e.g. "123 456". */
export const MAX_VERIFICATION_CODE_INPUT_LENGTH = CODE_LENGTH + 1;

export function findEmailCodeFactor(
  factors: FirstFactorLike[] | null | undefined,
): EmailCodeFactor | null {
  const factor = factors?.find(
    (candidate) => candidate.strategy === "email_code" && Boolean(candidate.emailAddressId),
  );
  if (!factor?.emailAddressId) return null;
  return {
    strategy: "email_code",
    emailAddressId: factor.emailAddressId,
    safeIdentifier: factor.safeIdentifier,
  };
}

/**
 * Clerk errors carry user-facing copy in `errors[].longMessage`. Anything else
 * (network failures, thrown strings, SDK internals) collapses to the caller's
 * fallback so raw internals never reach the screen.
 */
export function describeClerkError(error: unknown, fallback: string): string {
  if (typeof error !== "object" || error === null) return fallback;
  const errors = (error as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return fallback;
  const first = errors[0] as { longMessage?: unknown; message?: unknown };
  const message =
    typeof first?.longMessage === "string"
      ? first.longMessage
      : typeof first?.message === "string"
        ? first.message
        : null;
  return message && message.trim().length > 0 ? message : fallback;
}

const NEW_ACCOUNTS_UNAVAILABLE = "New accounts cannot be created from the app right now.";
const ACCOUNT_CANNOT_SIGN_IN = "This account cannot sign in. Contact support.";
const ALREADY_SIGNED_IN = "You are already signed in.";

/**
 * The Clerk error codes this app has its own copy for. Keys are Clerk's codes;
 * a code that is not listed here gets the caller's fallback.
 */
const KNOWN_CLERK_ERROR_COPY: Readonly<Record<string, string>> = {
  user_locked: "This account is locked. Try again later or contact support.",
  user_banned: ACCOUNT_CANNOT_SIGN_IN,
  user_deactivated: ACCOUNT_CANNOT_SIGN_IN,
  not_allowed_access: "This account is not allowed to sign in to Matrix OS.",
  not_allowed_to_sign_up: NEW_ACCOUNTS_UNAVAILABLE,
  sign_up_mode_restricted: NEW_ACCOUNTS_UNAVAILABLE,
  sign_up_restricted_waitlist: NEW_ACCOUNTS_UNAVAILABLE,
  signup_rate_limit_exceeded: "Too many attempts. Wait a moment and try again.",
  session_exists: ALREADY_SIGNED_IN,
  identifier_already_signed_in: ALREADY_SIGNED_IN,
};

/**
 * Resolves a Clerk error to copy written for this app. Clerk's own
 * `longMessage` is never returned: its wording and length are not ours to
 * vouch for, so an unlisted code collapses to the caller's fallback.
 */
export function describeKnownClerkError(error: unknown, fallback: string): string {
  if (typeof error !== "object" || error === null) return fallback;
  const errors = (error as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return fallback;
  for (const entry of errors) {
    const code = (entry as { code?: unknown } | null)?.code;
    if (typeof code === "string" && Object.hasOwn(KNOWN_CLERK_ERROR_COPY, code)) {
      return KNOWN_CLERK_ERROR_COPY[code];
    }
  }
  return fallback;
}

/**
 * `describeSignInFailure` for flows that only show copy this app wrote: errors
 * raised by these modules keep their message, and a raw Clerk error goes
 * through `describeKnownClerkError`.
 */
export function describeKnownSignInFailure(error: unknown, fallback: string): string {
  if (error instanceof EmailCodeSignInError) return error.message;
  return describeKnownClerkError(error, fallback);
}

/** True when Clerk lists `password` among the account's usable first factors. */
export function supportsPassword(factors: FirstFactorLike[] | null | undefined): boolean {
  return Boolean(factors?.some((factor) => factor.strategy === "password"));
}

export function hasClerkErrorCode(error: unknown, code: string): boolean {
  if (typeof error !== "object" || error === null) return false;
  const errors = (error as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return false;
  return errors.some((entry) => (entry as { code?: unknown })?.code === code);
}

/**
 * Looks the account up by its email and reports how it can sign in. Nothing is
 * sent yet: the caller asks for the password, or sends a code, next.
 */
export async function startEmailSignIn(
  signIn: SignInResourceLike,
  email: string,
): Promise<{ attempt: SignInAttemptLike; methods: SignInMethods }> {
  const identifier = normalizeSignInIdentifier(email);
  if (!isLikelyEmail(identifier)) {
    throw new EmailCodeSignInError("Enter a valid email address.");
  }

  let attempt: SignInAttemptLike;
  try {
    attempt = await signIn.create({ identifier });
  } catch (error: unknown) {
    if (hasClerkErrorCode(error, "form_identifier_not_found")) throw new AccountNotFoundError();
    throw new EmailCodeSignInError(
      describeKnownClerkError(error, "We couldn’t start sign-in. Try again in a moment."),
    );
  }

  const methods: SignInMethods = {
    password: supportsPassword(attempt.supportedFirstFactors),
    emailCode: findEmailCodeFactor(attempt.supportedFirstFactors),
  };
  if (!methods.password && !methods.emailCode) {
    throw new EmailCodeSignInError(
      "This account doesn’t use email sign-in. Continue with Apple, Google or GitHub instead.",
    );
  }
  return { attempt, methods };
}

/** Signs in with the password on the attempt `startEmailSignIn` returned. */
export async function submitPassword(attempt: SignInAttemptLike, password: string): Promise<string> {
  if (password.length === 0) {
    throw new EmailCodeSignInError("Enter your password.");
  }

  let result: SignInAttemptLike;
  try {
    result = await attempt.attemptFirstFactor({ strategy: "password", password });
  } catch (error: unknown) {
    if (hasClerkErrorCode(error, "form_password_incorrect")) throw new WrongPasswordError();
    if (hasClerkErrorCode(error, "too_many_requests")) throw new EmailCodeSignInError(TOO_MANY_ATTEMPTS);
    throw new EmailCodeSignInError(
      describeKnownClerkError(error, "We couldn’t sign you in. Try again in a moment."),
    );
  }

  if (result.status !== "complete" || !result.createdSessionId) {
    throw new EmailCodeSignInError(INCOMPLETE_SIGN_IN);
  }
  return result.createdSessionId;
}

/** Emails a sign-in code to the account. Also sends a new one on request. */
export async function sendEmailCode(attempt: SignInAttemptLike, factor: EmailCodeFactor): Promise<void> {
  try {
    await attempt.prepareFirstFactor({
      strategy: "email_code",
      emailAddressId: factor.emailAddressId,
    });
  } catch (error: unknown) {
    if (hasClerkErrorCode(error, "too_many_requests")) throw new EmailCodeSignInError(TOO_MANY_ATTEMPTS);
    throw new EmailCodeSignInError(
      describeKnownClerkError(error, "We couldn’t send the code. Try again in a moment."),
    );
  }
}

/** Names why Clerk refused a code, in this app's words. */
export function describeCodeFailure(error: unknown): CodeVerificationError {
  if (hasClerkErrorCode(error, "form_code_incorrect")) {
    return new CodeVerificationError("That code isn’t right. Check the email and try again.", "wrong");
  }
  if (hasClerkErrorCode(error, "verification_expired")) {
    return new CodeVerificationError("This code has expired. Send a new one.", "expired");
  }
  if (hasClerkErrorCode(error, "too_many_requests") || hasClerkErrorCode(error, "verification_failed")) {
    return new CodeVerificationError(TOO_MANY_ATTEMPTS, "locked");
  }
  return new CodeVerificationError(
    describeKnownClerkError(error, "That code didn’t work. Send a new one and try again."),
    "other",
  );
}

export async function submitEmailCode(
  attempt: SignInAttemptLike,
  code: string,
): Promise<string> {
  if (!isValidVerificationCode(code)) {
    throw new CodeVerificationError(`Enter the ${CODE_LENGTH}-digit code from your email.`, "other");
  }

  let result: SignInAttemptLike;
  try {
    result = await attempt.attemptFirstFactor({
      strategy: "email_code",
      code: stripCodeSpacing(code),
    });
  } catch (error: unknown) {
    throw describeCodeFailure(error);
  }

  if (result.status !== "complete" || !result.createdSessionId) {
    throw new CodeVerificationError(INCOMPLETE_SIGN_IN, "other");
  }

  return result.createdSessionId;
}

export function stripCodeSpacing(code: string): string {
  return code.replace(/\s/g, "");
}
