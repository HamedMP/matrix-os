import {
  AccountNotFoundError,
  CodeVerificationError,
  EmailCodeSignInError,
  MAX_VERIFICATION_CODE_INPUT_LENGTH,
  WrongPasswordError,
  sendEmailCode,
  startEmailSignIn,
  submitPassword,
  supportsPassword,
  describeClerkError,
  describeKnownClerkError,
  describeKnownSignInFailure,
  describeSignInFailure,
  findEmailCodeFactor,
  isLikelyEmail,
  isValidVerificationCode,
  normalizeSignInIdentifier,
  submitEmailCode,
} from "../lib/clerk-sign-in";

describe("normalizeSignInIdentifier", () => {
  it("trims surrounding whitespace", () => {
    expect(normalizeSignInIdentifier("  neo@matrix-os.com  ")).toBe("neo@matrix-os.com");
  });

  it("lowercases email addresses so iOS autocapitalisation does not break lookup", () => {
    expect(normalizeSignInIdentifier("Neo@Matrix-OS.com")).toBe("neo@matrix-os.com");
  });

  it("preserves username casing because usernames are case sensitive", () => {
    expect(normalizeSignInIdentifier(" TheOne ")).toBe("TheOne");
  });
});

describe("isLikelyEmail", () => {
  it.each([
    ["neo@matrix-os.com", true],
    ["neo+beta@matrix-os.co.uk", true],
    ["neo", false],
    ["neo@", false],
    ["@matrix-os.com", false],
    ["neo@matrix", false],
    ["neo @matrix-os.com", false],
    ["", false],
  ])("classifies %s as %s", (value, expected) => {
    expect(isLikelyEmail(value)).toBe(expected);
  });
});

describe("isValidVerificationCode", () => {
  it("accepts the six digit code Clerk emails", () => {
    expect(isValidVerificationCode("123456")).toBe(true);
  });

  it("ignores spaces pasted from the email client", () => {
    expect(isValidVerificationCode("123 456")).toBe(true);
  });

  it.each(["12345", "1234567", "12345a", ""])("rejects %s", (code) => {
    expect(isValidVerificationCode(code)).toBe(false);
  });
});

describe("findEmailCodeFactor", () => {
  it("returns the email code factor with its address id", () => {
    expect(
      findEmailCodeFactor([
        { strategy: "oauth_google" },
        { strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "n***@matrix-os.com" },
      ]),
    ).toEqual({
      strategy: "email_code",
      emailAddressId: "idn_1",
      safeIdentifier: "n***@matrix-os.com",
    });
  });

  it("returns null when the instance does not offer email codes", () => {
    expect(findEmailCodeFactor([{ strategy: "password" }])).toBeNull();
  });

  it("returns null for a missing factor list", () => {
    expect(findEmailCodeFactor(null)).toBeNull();
    expect(findEmailCodeFactor(undefined)).toBeNull();
  });

  it("ignores an email code factor with no address id because prepare would fail", () => {
    expect(findEmailCodeFactor([{ strategy: "email_code" }])).toBeNull();
  });
});

describe("describeClerkError", () => {
  it("prefers the Clerk long message written for end users", () => {
    const error = {
      errors: [
        {
          code: "form_identifier_not_found",
          message: "Couldn't find your account.",
          longMessage: "Couldn't find your account. Try a different email address.",
        },
      ],
    };
    expect(describeClerkError(error, "fallback")).toBe(
      "Couldn't find your account. Try a different email address.",
    );
  });

  it("falls back to the short message when there is no long message", () => {
    expect(describeClerkError({ errors: [{ message: "Incorrect code." }] }, "fallback")).toBe(
      "Incorrect code.",
    );
  });

  it("uses the fallback for network and unknown errors so raw internals never surface", () => {
    expect(describeClerkError(new Error("Network request failed"), "fallback")).toBe("fallback");
    expect(describeClerkError(undefined, "fallback")).toBe("fallback");
    expect(describeClerkError({ errors: [] }, "fallback")).toBe("fallback");
  });
});

describe("describeSignInFailure", () => {
  it("passes through copy this module already made safe", () => {
    expect(
      describeSignInFailure(new EmailCodeSignInError("Enter the 6-digit code."), "fallback"),
    ).toBe("Enter the 6-digit code.");
  });

  it("normalises a Clerk error thrown outside this module, such as by setActive", () => {
    expect(
      describeSignInFailure({ errors: [{ longMessage: "Session is expired." }] }, "fallback"),
    ).toBe("Session is expired.");
  });

  it("hides raw internals from any other failure", () => {
    expect(describeSignInFailure(new Error("ECONNREFUSED 10.0.0.1:443"), "fallback")).toBe(
      "fallback",
    );
  });
});

describe("MAX_VERIFICATION_CODE_INPUT_LENGTH", () => {
  it("still admits a code pasted with its separating space", () => {
    expect("123 456".length).toBe(MAX_VERIFICATION_CODE_INPUT_LENGTH);
    expect(isValidVerificationCode("123 456")).toBe(true);
  });
});

describe("supportsPassword", () => {
  it("is true when Clerk lists password for the account", () => {
    // A real response for an account that has one, alongside the code options.
    expect(
      supportsPassword([
        { strategy: "password" },
        { strategy: "email_code", emailAddressId: "idn_1" },
        { strategy: "reset_password_email_code", emailAddressId: "idn_1" },
      ]),
    ).toBe(true);
  });

  it("is false for an OAuth-only account, which Clerk gives no password factor", () => {
    expect(
      supportsPassword([
        { strategy: "email_code", emailAddressId: "idn_1" },
        { strategy: "oauth_google" },
        { strategy: "reset_password_email_code", emailAddressId: "idn_1" },
      ]),
    ).toBe(false);
  });

  it("is false for a missing factor list", () => {
    expect(supportsPassword(null)).toBe(false);
    expect(supportsPassword(undefined)).toBe(false);
  });
});

function createSignIn(overrides: Record<string, unknown> = {}) {
  const attempt: Record<string, unknown> = {
    status: "needs_first_factor",
    supportedFirstFactors: [
      { strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "n***@matrix-os.com" },
    ],
    prepareFirstFactor: jest.fn(() => Promise.resolve({ status: "needs_first_factor" })),
    attemptFirstFactor: jest.fn(() =>
      Promise.resolve({ status: "complete", createdSessionId: "sess_1" }),
    ),
    ...overrides,
  };
  return {
    attempt,
    signIn: { create: jest.fn(() => Promise.resolve(attempt)) },
  };
}

function clerkError(code: string, longMessage = "Whatever Clerk chose to say about it.") {
  return { errors: [{ code, longMessage }] };
}

describe("startEmailSignIn", () => {
  it("looks the account up by its lowercased email and reports how it can sign in", async () => {
    const { signIn, attempt } = createSignIn({
      supportedFirstFactors: [
        { strategy: "password" },
        { strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "n***@matrix-os.com" },
      ],
    });

    const result = await startEmailSignIn(signIn as never, "  Neo@Matrix-OS.com ");

    expect(signIn.create).toHaveBeenCalledWith({ identifier: "neo@matrix-os.com" });
    expect(result.attempt).toBe(attempt);
    expect(result.methods).toEqual({
      password: true,
      emailCode: { strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "n***@matrix-os.com" },
    });
    expect(attempt.prepareFirstFactor).not.toHaveBeenCalled();
  });

  it("reports an account without a password, which signs in with a code", async () => {
    const { signIn } = createSignIn();

    const { methods } = await startEmailSignIn(signIn as never, "neo@matrix-os.com");

    expect(methods.password).toBe(false);
    expect(methods.emailCode?.emailAddressId).toBe("idn_1");
  });

  it("asks for a real email address before calling Clerk", async () => {
    const { signIn } = createSignIn();

    await expect(startEmailSignIn(signIn as never, "neo")).rejects.toThrow("Enter a valid email address.");
    expect(signIn.create).not.toHaveBeenCalled();
  });

  it("says when no account uses that email", async () => {
    const signIn = { create: jest.fn(() => Promise.reject(clerkError("form_identifier_not_found"))) };

    const failure = startEmailSignIn(signIn as never, "nobody@matrix-os.com");

    await expect(failure).rejects.toBeInstanceOf(AccountNotFoundError);
    await expect(failure).rejects.toThrow("We couldn’t find an account with that email.");
  });

  it("uses this app's own words for any other Clerk failure", async () => {
    const signIn = { create: jest.fn(() => Promise.reject(clerkError("form_param_format_invalid", "pq: leaked"))) };

    await expect(startEmailSignIn(signIn as never, "neo@matrix-os.com")).rejects.toThrow(
      "We couldn’t start sign-in. Try again in a moment.",
    );
  });

  it("points an account with neither a password nor an email code at the other providers", async () => {
    const { signIn } = createSignIn({ supportedFirstFactors: [{ strategy: "oauth_google" }] });

    await expect(startEmailSignIn(signIn as never, "neo@matrix-os.com")).rejects.toThrow(
      "This account doesn’t use email sign-in. Continue with Apple, Google or GitHub instead.",
    );
  });
});

describe("submitPassword", () => {
  it("signs in with the password on the same attempt and returns the session", async () => {
    const { attempt } = createSignIn();

    await expect(submitPassword(attempt as never, "hunter2")).resolves.toBe("sess_1");
    expect(attempt.attemptFirstFactor).toHaveBeenCalledWith({ strategy: "password", password: "hunter2" });
  });

  it("asks for the password before calling Clerk", async () => {
    const { attempt } = createSignIn();

    await expect(submitPassword(attempt as never, "")).rejects.toThrow("Enter your password.");
    expect(attempt.attemptFirstFactor).not.toHaveBeenCalled();
  });

  it("says a wrong password is wrong, and offers the code", async () => {
    const { attempt } = createSignIn({
      attemptFirstFactor: jest.fn(() => Promise.reject(clerkError("form_password_incorrect"))),
    });

    const failure = submitPassword(attempt as never, "nope");

    await expect(failure).rejects.toBeInstanceOf(WrongPasswordError);
    await expect(failure).rejects.toThrow("That password isn’t right. Try again or email yourself a code.");
  });

  it("asks the user to wait after too many tries", async () => {
    const { attempt } = createSignIn({
      attemptFirstFactor: jest.fn(() => Promise.reject(clerkError("too_many_requests"))),
    });

    await expect(submitPassword(attempt as never, "nope")).rejects.toThrow(
      "Too many attempts. Wait a few minutes, then try again.",
    );
  });

  it("keeps this app's copy for a locked account", async () => {
    const { attempt } = createSignIn({
      attemptFirstFactor: jest.fn(() => Promise.reject(clerkError("user_locked"))),
    });

    await expect(submitPassword(attempt as never, "nope")).rejects.toThrow(
      "This account is locked. Try again later or contact support.",
    );
  });

  it("reports a sign-in that needs more than a password instead of silently succeeding", async () => {
    const { attempt } = createSignIn({
      attemptFirstFactor: jest.fn(() => Promise.resolve({ status: "needs_second_factor" })),
    });

    await expect(submitPassword(attempt as never, "hunter2")).rejects.toThrow(/could not be completed/i);
  });
});

describe("sendEmailCode", () => {
  const factor = { strategy: "email_code" as const, emailAddressId: "idn_1", safeIdentifier: "n***@matrix-os.com" };

  it("emails a code to the account's address", async () => {
    const { attempt } = createSignIn();

    await sendEmailCode(attempt as never, factor);

    expect(attempt.prepareFirstFactor).toHaveBeenCalledWith({ strategy: "email_code", emailAddressId: "idn_1" });
  });

  it("uses this app's own words when the code cannot be sent", async () => {
    const { attempt } = createSignIn({
      prepareFirstFactor: jest.fn(() => Promise.reject(clerkError("internal_error", "pq: leaked"))),
    });

    await expect(sendEmailCode(attempt as never, factor)).rejects.toThrow(
      "We couldn’t send the code. Try again in a moment.",
    );
  });

  it("asks the user to wait when codes are being sent too often", async () => {
    const { attempt } = createSignIn({
      prepareFirstFactor: jest.fn(() => Promise.reject(clerkError("too_many_requests"))),
    });

    await expect(sendEmailCode(attempt as never, factor)).rejects.toThrow(
      "Too many attempts. Wait a few minutes, then try again.",
    );
  });
});

describe("submitEmailCode", () => {
  it("returns the created session id when verification completes", async () => {
    const { attempt } = createSignIn();

    const sessionId = await submitEmailCode(attempt as never, "123 456");

    expect(attempt.attemptFirstFactor).toHaveBeenCalledWith({
      strategy: "email_code",
      code: "123456",
    });
    expect(sessionId).toBe("sess_1");
  });

  it("rejects a malformed code before calling Clerk", async () => {
    const { attempt } = createSignIn();

    await expect(submitEmailCode(attempt as never, "12")).rejects.toBeInstanceOf(
      EmailCodeSignInError,
    );
    expect(attempt.attemptFirstFactor).not.toHaveBeenCalled();
  });

  it("reports an incomplete sign-in instead of silently succeeding", async () => {
    const { attempt } = createSignIn({
      attemptFirstFactor: jest.fn(() => Promise.resolve({ status: "needs_second_factor" })),
    });

    await expect(submitEmailCode(attempt as never, "123456")).rejects.toThrow(
      /could not be completed/i,
    );
  });

  it("reports a completed status that carries no session id", async () => {
    const { attempt } = createSignIn({
      attemptFirstFactor: jest.fn(() => Promise.resolve({ status: "complete" })),
    });

    await expect(submitEmailCode(attempt as never, "123456")).rejects.toThrow(
      /could not be completed/i,
    );
  });

  it.each([
    ["form_code_incorrect", "wrong", "That code isn’t right. Check the email and try again."],
    ["verification_expired", "expired", "This code has expired. Send a new one."],
    ["too_many_requests", "locked", "Too many attempts. Wait a few minutes, then try again."],
    ["verification_failed", "locked", "Too many attempts. Wait a few minutes, then try again."],
    ["internal_error", "other", "That code didn’t work. Send a new one and try again."],
  ])("names a %s failure as %s, in this app's words", async (code, kind, copy) => {
    const { attempt } = createSignIn({
      attemptFirstFactor: jest.fn(() => Promise.reject(clerkError(code))),
    });

    const failure = submitEmailCode(attempt as never, "000000");

    await expect(failure).rejects.toMatchObject({ kind, message: copy });
    await expect(failure).rejects.toBeInstanceOf(CodeVerificationError);
  });
});

describe("describeKnownClerkError", () => {
  it.each([
    ["user_locked", "This account is locked. Try again later or contact support."],
    ["user_banned", "This account cannot sign in. Contact support."],
    ["user_deactivated", "This account cannot sign in. Contact support."],
    ["not_allowed_access", "This account is not allowed to sign in to Matrix OS."],
    ["not_allowed_to_sign_up", "New accounts cannot be created from the app right now."],
    ["sign_up_mode_restricted", "New accounts cannot be created from the app right now."],
    ["sign_up_restricted_waitlist", "New accounts cannot be created from the app right now."],
    ["signup_rate_limit_exceeded", "Too many attempts. Wait a moment and try again."],
    ["session_exists", "You are already signed in."],
    ["identifier_already_signed_in", "You are already signed in."],
  ])("has this app's own copy for %s", (code, copy) => {
    const error = { errors: [{ code, longMessage: "Whatever Clerk chose to say about it." }] };

    expect(describeKnownClerkError(error, "fallback")).toBe(copy);
  });

  it("never passes a provider message through, however it is worded", () => {
    const error = {
      errors: [
        {
          code: "form_param_format_invalid",
          longMessage: `pq: connection refused at 10.0.0.4 ${"x".repeat(4000)}`,
          message: "internal",
        },
      ],
    };

    expect(describeKnownClerkError(error, "fallback")).toBe("fallback");
  });

  it("finds a known code that is not the first error", () => {
    const error = { errors: [{ code: "form_param_unknown" }, { code: "user_locked" }] };

    expect(describeKnownClerkError(error, "fallback")).toBe(
      "This account is locked. Try again later or contact support.",
    );
  });

  it("does not mistake an inherited property name for a known code", () => {
    const error = { errors: [{ code: "constructor" }, { code: "toString" }] };

    expect(describeKnownClerkError(error, "fallback")).toBe("fallback");
  });

  it.each([null, undefined, "boom", new TypeError("Network request failed"), {}, { errors: [] }])(
    "falls back for %p",
    (error) => {
      expect(describeKnownClerkError(error, "fallback")).toBe("fallback");
    },
  );
});

describe("describeKnownSignInFailure", () => {
  it("keeps the copy of an error this module raised", () => {
    expect(describeKnownSignInFailure(new EmailCodeSignInError("Enter your password."), "x")).toBe(
      "Enter your password.",
    );
  });

  it("gives a raw Clerk error this app's copy or the fallback, never Clerk's text", () => {
    expect(
      describeKnownSignInFailure({ errors: [{ code: "user_locked", longMessage: "Locked!" }] }, "x"),
    ).toBe("This account is locked. Try again later or contact support.");
    expect(
      describeKnownSignInFailure({ errors: [{ code: "mystery", longMessage: "Leaky detail" }] }, "x"),
    ).toBe("x");
  });
});
