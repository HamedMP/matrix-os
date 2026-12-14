/**
 * Creating an account with an email address and a username the user picks.
 *
 * The account is created with the username and the accepted terms at once, so
 * Clerk reports a taken username or an existing email right away, against the
 * field the user can fix. The address is then verified with an emailed code.
 * Like `clerk-sign-in`, this stays free of React and `@clerk/clerk-expo`.
 */
import {
  CodeVerificationError,
  EmailCodeSignInError,
  TOO_MANY_ATTEMPTS,
  describeCodeFailure,
  hasClerkErrorCode,
  isLikelyEmail,
  isValidVerificationCode,
  normalizeSignInIdentifier,
  stripCodeSpacing,
} from "./clerk-sign-in";
import { AccountSetupError, completePendingSignUp, isSignUpsPausedError, type PendingSignUpLike } from "./clerk-sign-up";

/** The username becomes the Matrix handle that names the user's computer. */
const USERNAME_PATTERN = /^[a-z][a-z0-9-]{3,30}$/;
const USERNAME_MAX_LENGTH = 31;
export const USERNAME_RULES = "4–31 characters: lowercase letters, numbers and hyphens. Starts with a letter.";

const ENTER_VALID_EMAIL = "Enter a valid email address.";
const CREATE_FAILED = "We couldn’t create your account. Try again in a moment.";
const SEND_FAILED = "We couldn’t send the code. Try again in a moment.";
/** Clerk's bot check runs in a browser; the web sign-up can pass it. */
const CAPTCHA_CODES = ["captcha_invalid", "captcha_missing_token"];
const USERNAME_INVALID_CODES = ["form_username_invalid_length", "form_username_invalid_character"];

export type EmailSignUpLike = PendingSignUpLike & {
  prepareEmailAddressVerification: (params: { strategy: "email_code" }) => Promise<unknown>;
  attemptEmailAddressVerification: (params: { code: string }) => Promise<PendingSignUpLike>;
};

export type SignUpResourceLike = {
  create: (params: { emailAddress: string; username: string; legalAccepted: boolean }) => Promise<EmailSignUpLike>;
};

export type SignUpField = "email" | "username";
export type SignUpFieldProblem = "invalid" | "exists" | "taken";

/** A problem with one field of the form, in words to show under that field. */
export class SignUpFieldError extends EmailCodeSignInError {
  readonly field: SignUpField;
  readonly reason: SignUpFieldProblem;

  constructor(field: SignUpField, reason: SignUpFieldProblem, message: string) {
    super(message);
    this.name = "SignUpFieldError";
    this.field = field;
    this.reason = reason;
  }
}

/**
 * The username the form starts with: the address before the @, in lowercase
 * letters, digits and single hyphens. A Matrix handle starts with a letter, so
 * one that would not gets a "u-" in front. The user can change it.
 */
export function usernameFromEmail(email: string): string {
  const local = email.trim().split("@")[0] ?? "";
  const cleaned = local
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return "";
  const lettered = /^[a-z]/.test(cleaned) ? cleaned : `u-${cleaned}`;
  return lettered.slice(0, USERNAME_MAX_LENGTH).replace(/-+$/, "");
}

export function isValidUsername(value: string): boolean {
  return USERNAME_PATTERN.test(value);
}

/** The form field Clerk named in its error, if any. */
function clerkErrorParam(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const errors = (error as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return undefined;
  const meta = (errors[0] as { meta?: { paramName?: unknown } } | undefined)?.meta;
  return typeof meta?.paramName === "string" ? meta.paramName : undefined;
}

function describeCreateFailure(error: unknown): Error {
  if (hasClerkErrorCode(error, "form_identifier_exists")) {
    return clerkErrorParam(error) === "username"
      ? new SignUpFieldError("username", "taken", "That username is taken. Try another one.")
      : new SignUpFieldError("email", "exists", "This email already has an account.");
  }
  if (USERNAME_INVALID_CODES.some((code) => hasClerkErrorCode(error, code))) {
    return new SignUpFieldError("username", "invalid", USERNAME_RULES);
  }
  if (hasClerkErrorCode(error, "form_param_format_invalid") && clerkErrorParam(error) === "email_address") {
    return new SignUpFieldError("email", "invalid", ENTER_VALID_EMAIL);
  }
  if (isSignUpsPausedError(error)) {
    return new AccountSetupError("New accounts are paused.", "sign_ups_paused");
  }
  if (CAPTCHA_CODES.some((code) => hasClerkErrorCode(error, code))) {
    return new AccountSetupError("Finish creating your account on the web.", "finish_on_web");
  }
  // Clerk's own words can name its internals; only this app's copy is shown.
  return new AccountSetupError(CREATE_FAILED, "failed");
}

/**
 * Creates the account. Throws `SignUpFieldError` for a problem the user can
 * fix in the form, and `AccountSetupError` for anything else.
 */
export async function createEmailAccount(
  signUp: SignUpResourceLike,
  input: { email: string; username: string },
): Promise<EmailSignUpLike> {
  if (!isLikelyEmail(input.email)) throw new SignUpFieldError("email", "invalid", ENTER_VALID_EMAIL);
  if (!isValidUsername(input.username)) throw new SignUpFieldError("username", "invalid", USERNAME_RULES);

  try {
    return await signUp.create({
      emailAddress: normalizeSignInIdentifier(input.email),
      username: input.username,
      legalAccepted: true,
    });
  } catch (error: unknown) {
    throw describeCreateFailure(error);
  }
}

/** Emails a code that verifies the new account's address. */
export async function sendSignUpCode(signUp: EmailSignUpLike): Promise<void> {
  try {
    await signUp.prepareEmailAddressVerification({ strategy: "email_code" });
  } catch (error: unknown) {
    if (hasClerkErrorCode(error, "too_many_requests")) throw new EmailCodeSignInError(TOO_MANY_ATTEMPTS);
    throw new EmailCodeSignInError(SEND_FAILED);
  }
}

/**
 * Verifies the address with the emailed code and returns the new session.
 * Throws `CodeVerificationError` for a code problem, and `AccountSetupError`
 * when Clerk waits for something only the web sign-up can ask for.
 */
export async function verifySignUpCode(signUp: EmailSignUpLike, code: string): Promise<string> {
  if (!isValidVerificationCode(code)) {
    throw new CodeVerificationError("Enter the 6-digit code from your email.", "other");
  }

  let result: PendingSignUpLike;
  try {
    result = await signUp.attemptEmailAddressVerification({ code: stripCodeSpacing(code) });
  } catch (error: unknown) {
    throw describeCodeFailure(error);
  }
  return completePendingSignUp(result);
}
