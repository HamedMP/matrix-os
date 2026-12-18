import { act, configure, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { BackHandler } from "react-native";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
}));

jest.mock("expo-auth-session", () => ({
  makeRedirectUri: () => "matrixos://sso-callback",
}));

jest.mock("expo-web-browser", () => ({
  maybeCompleteAuthSession: jest.fn(),
}));

jest.mock("expo-apple-authentication", () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  signInAsync: jest.fn(),
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));

jest.mock("expo-application", () => ({ __esModule: true, applicationId: "com.matrixos.mobile" }));

const mockSetActive = jest.fn(() => Promise.resolve());
const mockSignUpCreate = jest.fn();
const mockPrepareVerification = jest.fn(() => Promise.resolve({}));
const mockAttemptVerification = jest.fn(() => Promise.resolve({ status: "complete", createdSessionId: "sess_new" }));
const mockSignInCreate = jest.fn();

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: false, getToken: jest.fn() }),
  useSSO: () => ({ startSSOFlow: jest.fn() }),
  useSignIn: () => ({ isLoaded: true, setActive: mockSetActive, signIn: { create: mockSignInCreate } }),
  useSignUp: () => ({ isLoaded: true, setActive: mockSetActive, signUp: { create: mockSignUpCreate } }),
}));

jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://app.matrix-os.com",
  getSelectedGatewayConnection: jest.fn(() => Promise.resolve({ url: "https://app.matrix-os.com" })),
  normalizeGatewayUrl: (url: string) => url,
  saveSelectedGatewayUrl: jest.fn(() => Promise.resolve()),
}));

import SignInScreen from "../app/sign-in";

const RULES = "4–31 characters: lowercase letters, numbers and hyphens. Starts with a letter.";

function clerkError(code: string, paramName?: string) {
  return { errors: [{ code, longMessage: "Whatever Clerk said.", meta: paramName ? { paramName } : {} }] };
}

function pendingSignUp() {
  return {
    status: "missing_requirements",
    createdSessionId: null,
    missingFields: [],
    unverifiedFields: ["email_address"],
    update: jest.fn(),
    prepareEmailAddressVerification: mockPrepareVerification,
    attemptEmailAddressVerification: mockAttemptVerification,
  };
}

function openFromWelcome() {
  render(<SignInScreen />);
  fireEvent.press(screen.getByRole("link", { name: "Create account" }));
}

function fillForm(email = "alex.lee@example.com") {
  fireEvent.changeText(screen.getByLabelText("Email"), email);
}

async function reachCode() {
  openFromWelcome();
  fillForm();
  fireEvent.press(screen.getByLabelText("Create account"));
  await screen.findByLabelText("Verification code");
}

/** Swipes the top step away from the left edge, as iOS reports it once the swipe lands. */
function swipeBack() {
  const top = screen.getAllByTestId(/^sign-in-step-/).at(-1);
  if (!top) throw new Error("No step is showing");
  fireEvent(top, "dismissed", { nativeEvent: { dismissCount: 1 } });
}

function pressBack() {
  const handler = jest.mocked(BackHandler.addEventListener).mock.calls.at(-1)?.[1];
  if (!handler) throw new Error("No back handler was registered");
  return handler({ type: "hardwareBackPress", timeStamp: Date.now() });
}

describe("Create account", () => {
  let warn: jest.SpyInstance;

  // The steps under the one showing stay mounted on the native stack, hidden
  // from screen readers. Query what the user can reach, as a screen reader would.
  beforeAll(() => configure({ defaultIncludeHiddenElements: false }));
  afterAll(() => configure({ defaultIncludeHiddenElements: true }));

  beforeEach(() => {
    jest.clearAllMocks();
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(BackHandler, "addEventListener");
    mockSignUpCreate.mockImplementation(() => Promise.resolve(pendingSignUp()));
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("opens from the welcome screen with an email, a username and the terms", () => {
    openFromWelcome();

    expect(screen.getByText(RULES).props.accessibilityLiveRegion).toBeUndefined();
    expect(screen.getByRole("header", { name: "Create your account" })).toBeTruthy();
    expect(screen.getByText("We’ll email you a 6-digit code to confirm it’s you.")).toBeTruthy();
    expect(screen.getByLabelText("Email").props.value).toBe("");
    expect(screen.getByText(RULES)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Terms of Service" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Sign in" })).toBeTruthy();
    expect(screen.getByLabelText("Create account").props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("starts the username from the email until the user changes it", () => {
    openFromWelcome();

    fillForm("Alex.Lee@example.com");
    expect(screen.getByLabelText("Username").props.value).toBe("alex-lee");

    fireEvent.changeText(screen.getByLabelText("Username"), "Neo-1");
    expect(screen.getByLabelText("Username").props.value).toBe("neo-1");
    fillForm("someone@example.com");
    expect(screen.getByLabelText("Username").props.value).toBe("neo-1");
  });

  it("carries the email typed on the sign-in step over, and goes back there", () => {
    render(<SignInScreen />);
    fireEvent.press(screen.getByLabelText("Continue with email"));
    fireEvent.changeText(screen.getByLabelText("Email"), "neo@matrix-os.com");

    fireEvent.press(screen.getByRole("link", { name: "Create an account" }));

    expect(screen.getByLabelText("Email").props.value).toBe("neo@matrix-os.com");
    expect(screen.getByLabelText("Username").props.value).toBe("neo");
    fireEvent.press(screen.getByLabelText("Back"));
    expect(screen.getByRole("header", { name: "Continue with email" })).toBeTruthy();
  });

  it("goes back to the welcome screen when opened from there", () => {
    openFromWelcome();

    fireEvent.press(screen.getByLabelText("Back"));

    expect(screen.getByText("Sign in or create an account.")).toBeTruthy();
  });

  it("creates the account, emails the code and asks for it", async () => {
    await reachCode();

    expect(mockSignUpCreate).toHaveBeenCalledWith({
      emailAddress: "alex.lee@example.com",
      username: "alex-lee",
      legalAccepted: true,
    });
    expect(mockPrepareVerification).toHaveBeenCalledWith({ strategy: "email_code" });
    expect(screen.getByRole("header", { name: "Verify your email" })).toBeTruthy();
    expect(screen.getByText("We sent a 6-digit code to alex.lee@example.com.")).toBeTruthy();
    expect(screen.getByLabelText("Verify and create account")).toBeTruthy();
  });

  it("says it is sending the code while the account is being made", async () => {
    mockSignUpCreate.mockImplementationOnce(() => new Promise(() => undefined));
    openFromWelcome();
    fillForm();

    fireEvent.press(screen.getByLabelText("Create account"));

    expect(await screen.findByLabelText("Sending code…")).toBeTruthy();
    expect(screen.getByLabelText("Email").props.editable).toBe(false);
  });

  it("shows the username rules in red for a username that breaks them, without calling Clerk", async () => {
    openFromWelcome();
    fillForm("al@example.com");

    fireEvent.press(screen.getByLabelText("Create account"));

    // The rules turn from a hint into the field's error, which is announced.
    await waitFor(() => expect(screen.getByText(RULES).props.accessibilityLiveRegion).toBe("polite"));
    expect(mockSignUpCreate).not.toHaveBeenCalled();
  });

  it("says a taken username is taken under the username, and clears it once edited", async () => {
    mockSignUpCreate.mockImplementationOnce(() => Promise.reject(clerkError("form_identifier_exists", "username")));
    openFromWelcome();
    fillForm();

    fireEvent.press(screen.getByLabelText("Create account"));

    expect(await screen.findByText("That username is taken. Try another one.")).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText("Username"), "alex-lee-2");
    expect(screen.queryByText("That username is taken. Try another one.")).toBeNull();
    expect(screen.getByText(RULES)).toBeTruthy();
  });

  it("offers sign in for an email that already has an account, with the email filled in", async () => {
    mockSignUpCreate.mockImplementationOnce(() => Promise.reject(clerkError("form_identifier_exists", "email_address")));
    openFromWelcome();
    fillForm();

    fireEvent.press(screen.getByLabelText("Create account"));

    expect(await screen.findByText(/This email already has an account\./)).toBeTruthy();
    fireEvent.press(screen.getByRole("link", { name: "Sign in instead" }));
    expect(screen.getByRole("header", { name: "Continue with email" })).toBeTruthy();
    expect(screen.getByLabelText("Email").props.value).toBe("alex.lee@example.com");
  });

  it("goes to sign in with the typed email from the link under the button", () => {
    openFromWelcome();
    fillForm("neo@matrix-os.com");

    fireEvent.press(screen.getByRole("link", { name: "Sign in" }));

    expect(screen.getByLabelText("Email").props.value).toBe("neo@matrix-os.com");
  });

  it("says new accounts are paused when Clerk is not taking them", async () => {
    mockSignUpCreate.mockImplementationOnce(() => Promise.reject(clerkError("sign_up_restricted_waitlist")));
    openFromWelcome();
    fillForm();

    fireEvent.press(screen.getByLabelText("Create account"));

    expect(await screen.findByText("New accounts are paused")).toBeTruthy();
  });

  it("sends the sign-up to the web when Clerk's bot check cannot run in the app", async () => {
    mockSignUpCreate.mockImplementationOnce(() => Promise.reject(clerkError("captcha_invalid")));
    openFromWelcome();
    fillForm();

    fireEvent.press(screen.getByLabelText("Create account"));

    expect(await screen.findByText("Finish creating your account")).toBeTruthy();
    expect(
      screen.getByText("Your account needs one more step. Finish on the web, then come back and sign in."),
    ).toBeTruthy();
  });

  it("does not create a second account when only the code failed to send", async () => {
    mockPrepareVerification.mockImplementationOnce(() => Promise.reject(clerkError("mystery")));
    openFromWelcome();
    fillForm();

    fireEvent.press(screen.getByLabelText("Create account"));
    expect(await screen.findByText("We couldn’t send the code. Try again in a moment.")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Create account"));

    await screen.findByLabelText("Verification code");
    expect(mockSignUpCreate).toHaveBeenCalledTimes(1);
    expect(mockPrepareVerification).toHaveBeenCalledTimes(2);
  });

  // A new account has no computer yet, so it goes to the setup check at "/"
  // (which shows "Set up your free computer"), not straight into the app.
  it("verifies the code on the sixth digit and hands the new account to the setup check", async () => {
    await reachCode();

    fireEvent.changeText(screen.getByLabelText("Verification code"), "482615");

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
    expect(mockReplace).not.toHaveBeenCalledWith("/(drawer)");
    expect(mockAttemptVerification).toHaveBeenCalledWith({ code: "482615" });
    expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_new" });
  });

  it("says a wrong code is wrong, and goes back to the form keeping what was typed", async () => {
    mockAttemptVerification.mockImplementationOnce(() => Promise.reject(clerkError("form_code_incorrect")));
    await reachCode();

    fireEvent.changeText(screen.getByLabelText("Verification code"), "123450");
    expect(await screen.findByText("That code isn’t right. Check the email and try again.")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Use a different email"));
    expect(screen.getByLabelText("Email").props.value).toBe("alex.lee@example.com");
    expect(screen.getByLabelText("Username").props.value).toBe("alex-lee");
  });

  it("keeps a verified account when its session does not start, and signs in again without a new code", async () => {
    mockSetActive.mockImplementationOnce(() => Promise.reject(new Error("network")));
    await reachCode();

    fireEvent.changeText(screen.getByLabelText("Verification code"), "482615");

    expect(await screen.findByText("Your email is verified")).toBeTruthy();
    expect(
      screen.getByText("Your account is ready, but we couldn’t sign you in. Try again to continue."),
    ).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Try again"));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
    expect(mockSetActive).toHaveBeenCalledTimes(2);
    expect(mockAttemptVerification).toHaveBeenCalledTimes(1);
    expect(mockPrepareVerification).toHaveBeenCalledTimes(1);
  });

  it("steps from the code back to the form with Android's back button, then leaves", async () => {
    await reachCode();

    act(() => {
      expect(pressBack()).toBe(true);
    });
    expect(screen.getByRole("header", { name: "Create your account" })).toBeTruthy();
    act(() => {
      expect(pressBack()).toBe(true);
    });
    expect(screen.getByText("Sign in or create an account.")).toBeTruthy();
  });

  it("swipes from the code back to the form, then back to the welcome screen", async () => {
    await reachCode();

    act(() => swipeBack());
    expect(screen.getByRole("header", { name: "Create your account" })).toBeTruthy();
    expect(screen.getByLabelText("Email").props.value).toBe("alex.lee@example.com");
    act(() => swipeBack());
    expect(screen.getAllByTestId(/^sign-in-step-/).map((step) => step.props.testID)).toEqual(["sign-in-step-welcome"]);
  });

  it("offers no swipe back from a verified account that is still signing in", async () => {
    mockSetActive.mockImplementationOnce(() => Promise.reject(new Error("network")));
    await reachCode();

    fireEvent.changeText(screen.getByLabelText("Verification code"), "482615");
    await screen.findByText("Your email is verified");

    const verified = screen.getAllByTestId(/^sign-in-step-/).at(-1);
    expect(verified?.props.testID).toBe("sign-in-step-email-verified");
    expect(verified?.props.gestureEnabled).toBe(false);
  });
});
