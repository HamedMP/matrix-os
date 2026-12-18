import { CodeVerificationError } from "../lib/clerk-sign-in";
import { AccountSetupError } from "../lib/clerk-sign-up";
import {
  SignUpFieldError,
  USERNAME_RULES,
  createEmailAccount,
  isValidUsername,
  sendSignUpCode,
  usernameFromEmail,
  verifySignUpCode,
  type EmailSignUpLike,
  type SignUpResourceLike,
} from "../lib/clerk-email-sign-up";

function clerkError(code: string, paramName?: string) {
  return { errors: [{ code, longMessage: "Whatever Clerk said.", meta: paramName ? { paramName } : {} }] };
}

function pending(overrides: Partial<EmailSignUpLike> = {}): EmailSignUpLike {
  return {
    status: "missing_requirements",
    createdSessionId: null,
    missingFields: [],
    unverifiedFields: ["email_address"],
    emailAddress: "alex.lee@example.com",
    update: jest.fn(),
    prepareEmailAddressVerification: jest.fn(() => Promise.resolve({})),
    attemptEmailAddressVerification: jest.fn(() => Promise.resolve({ status: "complete", createdSessionId: "sess_new" })),
    ...overrides,
  } as EmailSignUpLike;
}

function resource(create: SignUpResourceLike["create"]): SignUpResourceLike {
  return { create };
}

describe("usernameFromEmail", () => {
  it.each([
    ["alex.lee@example.com", "alex-lee"],
    ["Alex_Lee+matrix@example.com", "alex-lee-matrix"],
    ["  ALEX@example.com ", "alex"],
    ["42nd.street@example.com", "u-42nd-street"],
    ["a@example.com", "a"],
    ["", ""],
    ["@example.com", ""],
  ])("starts %s as %s", (email, username) => {
    expect(usernameFromEmail(email)).toBe(username);
  });

  it("keeps the username within a Matrix handle's 31 characters, without a trailing hyphen", () => {
    const username = usernameFromEmail("the.quick.brown.fox.jumps.over.the.lazy.dog@example.com");
    expect(username.length).toBeLessThanOrEqual(31);
    expect(username).toBe("the-quick-brown-fox-jumps-over");
  });
});

describe("isValidUsername", () => {
  it.each(["alex", "alex-lee", "a1b2", "a".repeat(31)])("accepts %s", (value) => {
    expect(isValidUsername(value)).toBe(true);
  });

  it.each(["", "ale", "a".repeat(32), "1alex", "-alex", "Alex", "alex_lee", "alex lee", "alex.lee"])(
    "refuses %s",
    (value) => {
      expect(isValidUsername(value)).toBe(false);
    },
  );

  it("names the rules it checks", () => {
    expect(USERNAME_RULES).toBe("4–31 characters: lowercase letters, numbers and hyphens. Starts with a letter.");
  });
});

describe("createEmailAccount", () => {
  it("creates the account with the email, the username and the accepted terms", async () => {
    const created = pending();
    const create = jest.fn(() => Promise.resolve(created));

    await expect(createEmailAccount(resource(create), { email: " Alex.Lee@Example.com ", username: "alex-lee" })).resolves.toBe(
      created,
    );
    expect(create).toHaveBeenCalledWith({ emailAddress: "alex.lee@example.com", username: "alex-lee", legalAccepted: true });
  });

  it("refuses an address that is not an email before calling Clerk", async () => {
    const create = jest.fn();

    await expect(createEmailAccount(resource(create), { email: "alex", username: "alex-lee" })).rejects.toMatchObject({
      field: "email",
      reason: "invalid",
      message: "Enter a valid email address.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a username that breaks the rules before calling Clerk", async () => {
    const create = jest.fn();

    await expect(
      createEmailAccount(resource(create), { email: "alex@example.com", username: "Al" }),
    ).rejects.toMatchObject({ field: "username", reason: "invalid", message: USERNAME_RULES });
    expect(create).not.toHaveBeenCalled();
  });

  it("says the email already has an account, so the screen can offer sign in", async () => {
    const create = jest.fn(() => Promise.reject(clerkError("form_identifier_exists", "email_address")));

    const error = await createEmailAccount(resource(create), { email: "alex@example.com", username: "alex-lee" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SignUpFieldError);
    expect(error).toMatchObject({ field: "email", reason: "exists", message: "This email already has an account." });
  });

  it("says the username is taken only once Clerk reports it", async () => {
    const create = jest.fn(() => Promise.reject(clerkError("form_identifier_exists", "username")));

    await expect(
      createEmailAccount(resource(create), { email: "alex@example.com", username: "alex-lee" }),
    ).rejects.toMatchObject({ field: "username", reason: "taken", message: "That username is taken. Try another one." });
  });

  it.each(["form_username_invalid_length", "form_username_invalid_character"])(
    "shows the username rules when Clerk refuses the username with %s",
    async (code) => {
      const create = jest.fn(() => Promise.reject(clerkError(code, "username")));

      await expect(
        createEmailAccount(resource(create), { email: "alex@example.com", username: "alex-lee" }),
      ).rejects.toMatchObject({ field: "username", reason: "invalid", message: USERNAME_RULES });
    },
  );

  it("says the address is not valid when Clerk refuses its format", async () => {
    const create = jest.fn(() => Promise.reject(clerkError("form_param_format_invalid", "email_address")));

    await expect(
      createEmailAccount(resource(create), { email: "alex@example.com", username: "alex-lee" }),
    ).rejects.toMatchObject({ field: "email", reason: "invalid", message: "Enter a valid email address." });
  });

  it("reports paused sign-ups as paused", async () => {
    const create = jest.fn(() => Promise.reject(clerkError("sign_up_mode_restricted")));

    const error = await createEmailAccount(resource(create), { email: "alex@example.com", username: "alex-lee" }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AccountSetupError);
    expect(error).toMatchObject({ reason: "sign_ups_paused" });
  });

  it.each(["captcha_invalid", "captcha_missing_token"])(
    "sends the sign-up to the web when Clerk's bot check (%s) cannot run in the app",
    async (code) => {
      const create = jest.fn(() => Promise.reject(clerkError(code)));

      await expect(
        createEmailAccount(resource(create), { email: "alex@example.com", username: "alex-lee" }),
      ).rejects.toMatchObject({ reason: "finish_on_web" });
    },
  );

  it("does not show Clerk's own words for anything else", async () => {
    const create = jest.fn(() => Promise.reject(clerkError("mystery_failure")));

    await expect(
      createEmailAccount(resource(create), { email: "alex@example.com", username: "alex-lee" }),
    ).rejects.toMatchObject({ reason: "failed", message: "We couldn’t create your account. Try again in a moment." });
  });
});

describe("sendSignUpCode", () => {
  it("emails a code to the new account's address", async () => {
    const signUp = pending();

    await sendSignUpCode(signUp);
    expect(signUp.prepareEmailAddressVerification).toHaveBeenCalledWith({ strategy: "email_code" });
  });

  it("asks the user to wait when too many codes were sent", async () => {
    const signUp = pending({ prepareEmailAddressVerification: jest.fn(() => Promise.reject(clerkError("too_many_requests"))) });

    await expect(sendSignUpCode(signUp)).rejects.toThrow("Too many attempts. Wait a few minutes, then try again.");
  });

  it("does not show Clerk's own words when sending fails", async () => {
    const signUp = pending({ prepareEmailAddressVerification: jest.fn(() => Promise.reject(clerkError("mystery"))) });

    await expect(sendSignUpCode(signUp)).rejects.toThrow("We couldn’t send the code. Try again in a moment.");
  });
});

describe("verifySignUpCode", () => {
  it("returns the new session once the code verifies the address", async () => {
    const signUp = pending();

    await expect(verifySignUpCode(signUp, "482 615")).resolves.toBe("sess_new");
    expect(signUp.attemptEmailAddressVerification).toHaveBeenCalledWith({ code: "482615" });
  });

  it("refuses a code that is not six digits without calling Clerk", async () => {
    const signUp = pending();

    await expect(verifySignUpCode(signUp, "12345")).rejects.toBeInstanceOf(CodeVerificationError);
    expect(signUp.attemptEmailAddressVerification).not.toHaveBeenCalled();
  });

  it.each([
    ["form_code_incorrect", "wrong"],
    ["verification_expired", "expired"],
    ["too_many_requests", "locked"],
    ["verification_failed", "locked"],
    ["mystery", "other"],
  ])("reports %s as a %s code", async (code, kind) => {
    const signUp = pending({ attemptEmailAddressVerification: jest.fn(() => Promise.reject(clerkError(code))) });

    await expect(verifySignUpCode(signUp, "123456")).rejects.toMatchObject({ kind });
  });

  it("fills in what Clerk still waits for once the address is verified", async () => {
    const update = jest.fn(() => Promise.resolve({ status: "complete", createdSessionId: "sess_filled" }));
    const signUp = pending({
      attemptEmailAddressVerification: jest.fn(() =>
        Promise.resolve({
          status: "missing_requirements",
          createdSessionId: null,
          missingFields: ["legal_accepted"],
          unverifiedFields: [],
          emailAddress: "alex.lee@example.com",
          update,
        }),
      ),
    });

    await expect(verifySignUpCode(signUp, "123456")).resolves.toBe("sess_filled");
    expect(update).toHaveBeenCalledWith({ legalAccepted: true });
  });

  it("sends the sign-up to the web when Clerk waits for something the app cannot ask for", async () => {
    const signUp = pending({
      attemptEmailAddressVerification: jest.fn(() =>
        Promise.resolve({
          status: "missing_requirements",
          createdSessionId: null,
          missingFields: ["phone_number"],
          unverifiedFields: [],
          update: jest.fn(),
        }),
      ),
    });

    await expect(verifySignUpCode(signUp, "123456")).rejects.toMatchObject({ reason: "finish_on_web" });
  });
});
