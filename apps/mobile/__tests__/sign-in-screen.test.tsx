import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Linking, StyleSheet } from "react-native";

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace }),
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

jest.mock("expo-auth-session", () => ({
  makeRedirectUri: () => "matrixos://sso-callback",
}));

jest.mock("expo-web-browser", () => ({
  maybeCompleteAuthSession: jest.fn(),
}));

// The native Apple button and sheet have their own suite in
// sign-in-screen-apple.test.tsx; here they only need to load.
jest.mock("expo-apple-authentication", () => ({
  AppleAuthenticationButton: () => null,
  AppleAuthenticationButtonType: { SIGN_IN: 0 },
  AppleAuthenticationButtonStyle: { WHITE: 0, BLACK: 2 },
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));

const mockStartSSOFlow = jest.fn();
const mockApplication = { applicationId: "com.matrixos.mobile" };
jest.mock("expo-application", () => ({ __esModule: true, get applicationId() { return mockApplication.applicationId; } }));
const mockSetActive = jest.fn(() => Promise.resolve());
const mockCreate = jest.fn();
const mockCreateSignUp = jest.fn();
const mockPrepareEmailAddressVerification = jest.fn();
const mockAttemptEmailAddressVerification = jest.fn();
const mockUpdateSignUp = jest.fn();
const mockPrepareFirstFactor = jest.fn(() => Promise.resolve({ status: "needs_first_factor" }));
const mockAttemptFirstFactor = jest.fn(() =>
  Promise.resolve({ status: "complete", createdSessionId: "sess_1" }),
);

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: false }),
  useSSO: () => ({ startSSOFlow: mockStartSSOFlow }),
  useSignIn: () => ({
    isLoaded: true,
    setActive: mockSetActive,
    signIn: { create: mockCreate },
  }),
  useSignUp: () => ({ isLoaded: true, setActive: mockSetActive, signUp: { create: mockCreateSignUp } }),
}));

const mockNormalizeGatewayUrl = jest.fn((url: string) => url);
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://app.matrix-os.com",
  getSelectedGatewayConnection: jest.fn(() =>
    Promise.resolve({ url: "https://app.matrix-os.com" }),
  ),
  isHostedGatewayUrl: (url: string) => url === "https://app.matrix-os.com",
  normalizeGatewayUrl: (url: string) => mockNormalizeGatewayUrl(url),
  saveSelectedGatewayBasicAuth: jest.fn(),
  saveSelectedGatewayUrl: jest.fn(() => Promise.resolve()),
}));

jest.mock("../app/_layout", () => ({
  useGateway: () => ({ setGateway: jest.fn() }),
}));

import SignInScreen from "../app/sign-in";

function attemptWithEmailCodeFactor() {
  return {
    status: "needs_first_factor",
    supportedFirstFactors: [
      { strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "n***@matrix-os.com" },
    ],
    prepareFirstFactor: mockPrepareFirstFactor,
    attemptFirstFactor: mockAttemptFirstFactor,
  };
}

describe("SignInScreen email code flow", () => {
  beforeEach(() => {
    mockApplication.applicationId = "com.matrixos.mobile";
    jest.clearAllMocks();
    mockNormalizeGatewayUrl.mockImplementation((url: string) => url);
    mockCreate.mockImplementation(() => Promise.resolve(attemptWithEmailCodeFactor()));
  });

  it("creates a passwordless account after verification and enters the hosted setup journey", async () => {
    mockCreateSignUp.mockResolvedValueOnce({
      prepareEmailAddressVerification: mockPrepareEmailAddressVerification,
      attemptEmailAddressVerification: mockAttemptEmailAddressVerification,
    });
    mockPrepareEmailAddressVerification.mockResolvedValueOnce({});
    mockAttemptEmailAddressVerification.mockResolvedValueOnce({
      status: "missing_requirements",
      emailAddress: "new-user@example.invalid",
      missingFields: ["username", "legal_accepted"],
      unverifiedFields: [],
      update: mockUpdateSignUp,
    });
    mockUpdateSignUp.mockResolvedValueOnce({ status: "complete", createdSessionId: "sess_new" });
    render(<SignInScreen />);

    fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
    expect(screen.queryByLabelText("Password")).toBeNull();
    fireEvent.changeText(screen.getByLabelText("Email address"), "New-User@example.invalid");
    fireEvent.press(screen.getByRole("button", { name: "Send code" }));

    const code = await screen.findByLabelText("Verification code");
    expect(mockCreateSignUp).toHaveBeenCalledWith({ emailAddress: "new-user@example.invalid" });
    expect(mockPrepareEmailAddressVerification).toHaveBeenCalledWith({ strategy: "email_code" });
    expect(mockUpdateSignUp).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "Terms of Service" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Resend code in/ }).props.accessibilityState.disabled).toBe(true);

    fireEvent.changeText(code, "123456");
    fireEvent.press(screen.getByRole("button", { name: "Verify and create account" }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
    expect(mockAttemptEmailAddressVerification).toHaveBeenCalledWith({ code: "123456" });
    expect(mockUpdateSignUp).toHaveBeenCalledWith({ username: "new-user", legalAccepted: true });
    expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_new" });
  });

  it("uses the existing account's sign-in code instead of creating a duplicate", async () => {
    mockCreateSignUp.mockRejectedValueOnce({ errors: [{ code: "form_identifier_exists" }] });
    render(<SignInScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
    fireEvent.changeText(screen.getByLabelText("Email address"), "existing@example.invalid");
    fireEvent.press(screen.getByRole("button", { name: "Send code" }));

    fireEvent.changeText(await screen.findByLabelText("Verification code"), "123456");
    fireEvent.press(screen.getByRole("button", { name: "Verify and sign in" }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
    expect(mockPrepareFirstFactor).toHaveBeenCalledWith({ strategy: "email_code", emailAddressId: "idn_1" });
    expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_1" });
    expect(mockUpdateSignUp).not.toHaveBeenCalled();
  });

  it("keeps the address and offers recovery when Clerk rejects the signup code", async () => {
    mockCreateSignUp.mockResolvedValueOnce({
      prepareEmailAddressVerification: mockPrepareEmailAddressVerification,
      attemptEmailAddressVerification: mockAttemptEmailAddressVerification,
    });
    mockPrepareEmailAddressVerification.mockResolvedValueOnce({});
    mockAttemptEmailAddressVerification.mockRejectedValueOnce({ errors: [{ code: "form_code_incorrect" }] });
    render(<SignInScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
    fireEvent.changeText(screen.getByLabelText("Email address"), "new-user@example.invalid");
    fireEvent.press(screen.getByRole("button", { name: "Send code" }));

    fireEvent.changeText(await screen.findByLabelText("Verification code"), "123450");
    fireEvent.press(screen.getByRole("button", { name: "Verify and create account" }));
    expect(await screen.findByText("That code is wrong or expired. Check it or resend a new code.")).toBeTruthy();
    expect(screen.getByText(/new-user@example\.invalid/)).toBeTruthy();
    expect(mockUpdateSignUp).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Use a different email" }));
    expect(screen.getByLabelText("Email address")).toBeTruthy();
  });

  it("resends on the same signup attempt only after the cooldown", async () => {
    jest.useFakeTimers();
    try {
      mockCreateSignUp.mockResolvedValueOnce({
        prepareEmailAddressVerification: mockPrepareEmailAddressVerification,
        attemptEmailAddressVerification: mockAttemptEmailAddressVerification,
      });
      mockPrepareEmailAddressVerification.mockResolvedValue({});
      render(<SignInScreen />);
      fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
      fireEvent.changeText(screen.getByLabelText("Email address"), "new-user@example.invalid");
      fireEvent.press(screen.getByRole("button", { name: "Send code" }));
      await screen.findByLabelText("Verification code");

      act(() => jest.advanceTimersByTime(29_000));
      fireEvent.press(screen.getByRole("button", { name: "Resend code in 1s" }));
      expect(mockPrepareEmailAddressVerification).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(1000));
      fireEvent.press(screen.getByRole("button", { name: "Resend code" }));
      await screen.findByRole("button", { name: "Resend code in 30s" });
      expect(mockCreateSignUp).toHaveBeenCalledTimes(1);
      expect(mockPrepareEmailAddressVerification).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("lets a verified user retry session activation without another email code", async () => {
    mockCreateSignUp.mockResolvedValueOnce({
      prepareEmailAddressVerification: mockPrepareEmailAddressVerification,
      attemptEmailAddressVerification: mockAttemptEmailAddressVerification,
    });
    mockPrepareEmailAddressVerification.mockResolvedValueOnce({});
    mockAttemptEmailAddressVerification.mockResolvedValueOnce({ status: "complete", createdSessionId: "sess_verified" });
    mockSetActive.mockRejectedValueOnce(new Error("unavailable"));
    render(<SignInScreen />);
    fireEvent.press(screen.getByRole("button", { name: "Create an account" }));
    fireEvent.changeText(screen.getByLabelText("Email address"), "new-user@example.invalid");
    fireEvent.press(screen.getByRole("button", { name: "Send code" }));
    fireEvent.changeText(await screen.findByLabelText("Verification code"), "123456");
    fireEvent.press(screen.getByRole("button", { name: "Verify and create account" }));
    expect(await screen.findByText("Your email is verified. Try again to continue.")).toBeTruthy();
    expect(screen.queryByLabelText("Verification code")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
    expect(mockAttemptEmailAddressVerification).toHaveBeenCalledTimes(1);
    expect(mockSetActive).toHaveBeenCalledTimes(2);
  });

  it("refuses SSO from the wrong native binary before calling Clerk", async () => {
    mockApplication.applicationId = "com.matrixos.mobile.gmailpilot";
    render(<SignInScreen />);
    fireEvent.press(screen.getByLabelText("Continue with Google"));
    await waitFor(() => expect(screen.getByText("Check the mobile OAuth redirect URL and try again.")).toBeTruthy());
    expect(mockStartSSOFlow).not.toHaveBeenCalled();
  });

  it.each(["password", "email-code"])("refuses %s from the wrong native binary before calling Clerk", async method => {
    mockApplication.applicationId = "com.matrixos.mobile.gmailpilot";
    render(<SignInScreen />);
    fireEvent.changeText(screen.getByLabelText("Email address"), "person@example.invalid");
    if (method === "password") {
      fireEvent.changeText(screen.getByLabelText("Password"), "test-password");
      fireEvent.press(screen.getByText("Sign in"));
    } else fireEvent.press(screen.getByLabelText("Email me a code instead"));
    expect(await screen.findByText("Mobile connection unavailable")).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it("refuses a saved email-code attempt under the wrong native target", async () => {
    render(<SignInScreen />);
    fireEvent.changeText(screen.getByLabelText("Email address"), "person@example.invalid");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));
    await screen.findByLabelText("Verification code");
    mockApplication.applicationId = "com.matrixos.mobile.gmailpilot";
    fireEvent.changeText(screen.getByLabelText("Verification code"), "123456");
    fireEvent.press(screen.getByText("Verify and sign in"));
    expect(await screen.findByText("Mobile connection unavailable")).toBeTruthy();
    expect(mockAttemptFirstFactor).not.toHaveBeenCalled();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it("rechecks the native target after email-code verification before activation", async () => {
    let release!: (value: { status: string; createdSessionId: string }) => void;
    mockAttemptFirstFactor.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    render(<SignInScreen />);
    fireEvent.changeText(screen.getByLabelText("Email address"), "person@example.invalid");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));
    await screen.findByLabelText("Verification code");
    fireEvent.changeText(screen.getByLabelText("Verification code"), "123456");
    fireEvent.press(screen.getByText("Verify and sign in"));
    await waitFor(() => expect(mockAttemptFirstFactor).toHaveBeenCalledTimes(1));
    mockApplication.applicationId = "com.matrixos.mobile.gmailpilot";
    release({ status: "complete", createdSessionId: "sess_1" });
    expect(await screen.findByText("Mobile connection unavailable")).toBeTruthy();
    expect(mockSetActive).not.toHaveBeenCalled();
  });

  it("signs in with a password in one call, without emailing a code", async () => {
    mockCreate.mockImplementationOnce(() =>
      Promise.resolve({ status: "complete", createdSessionId: "sess_pw" }),
    );
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "nima@finna.ai");
    fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
    fireEvent.press(screen.getByText("Sign in"));

    await waitFor(() => {
      expect(mockCreate).toHaveBeenCalledWith({
        identifier: "nima@finna.ai",
        strategy: "password",
        password: "hunter2",
      });
    });
    expect(mockPrepareFirstFactor).not.toHaveBeenCalled();
    expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_pw" });
    expect(mockReplace).toHaveBeenCalledWith("/(drawer)");
  });

  it("points an account with no password at the code path instead of dead-ending", async () => {
    mockCreate.mockImplementationOnce(() =>
      Promise.reject({
        errors: [
          {
            code: "strategy_for_user_invalid",
            longMessage: "The verification strategy is not valid for this account",
          },
        ],
      }),
    );
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "oauth-only@matrix-os.com");
    fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
    fireEvent.press(screen.getByText("Sign in"));

    expect(await screen.findByText(/no password/i)).toBeTruthy();
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Email me a code instead")).toBeTruthy();
  });

  it("does not start a second attempt when the keyboard submits again mid-flight", async () => {
    let releaseFirstAttempt: (value: unknown) => void = () => {};
    mockCreate.mockImplementationOnce(
      () => new Promise((resolve) => { releaseFirstAttempt = resolve; }),
    );
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "nima@finna.ai");
    fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");

    const passwordInput = screen.getByLabelText("Password");
    fireEvent(passwordInput, "submitEditing");
    fireEvent(passwordInput, "submitEditing");
    fireEvent(passwordInput, "submitEditing");

    await waitFor(() => {
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    releaseFirstAttempt({ status: "complete", createdSessionId: "sess_pw" });
    await waitFor(() => {
      expect(mockSetActive).toHaveBeenCalledTimes(1);
    });
  });

  it("drops the no-password hint once the email is changed to another account", async () => {
    mockCreate.mockImplementationOnce(() =>
      Promise.reject({ errors: [{ code: "strategy_for_user_invalid" }] }),
    );
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "oauth-only@matrix-os.com");
    fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
    fireEvent.press(screen.getByText("Sign in"));

    expect(await screen.findByText(/no password/i)).toBeTruthy();

    fireEvent.changeText(screen.getByLabelText("Email address"), "someone-else@matrix-os.com");

    expect(screen.queryByText(/no password/i)).toBeNull();
  });

  it("keeps Sign in disabled until both fields are filled", () => {
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "nima@finna.ai");
    fireEvent.press(screen.getByText("Sign in"));

    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("lets the scroll view lift a focused field above the keyboard", () => {
    // Without this the centred layout leaves the email and code inputs hidden
    // behind the iOS keyboard as soon as they are focused.
    const { UNSAFE_getByType } = render(<SignInScreen />);
    const { ScrollView } = require("react-native");

    expect(UNSAFE_getByType(ScrollView).props.automaticallyAdjustKeyboardInsets).toBe(true);
  });

  it("offers email and password sign-in next to the OAuth providers", () => {
    render(<SignInScreen />);

    expect(screen.getByLabelText("Continue with Google")).toBeTruthy();
    expect(screen.getByLabelText("Continue with GitHub")).toBeTruthy();
    expect(screen.getByText("Sign in")).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect(screen.getByLabelText("Email me a code instead")).toBeTruthy();
  });

  it("sends a code, verifies it, and activates the session", async () => {
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "Neo@Matrix-OS.com");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));

    await waitFor(() => {
      expect(mockCreate).toHaveBeenCalledWith({ identifier: "neo@matrix-os.com" });
    });
    expect(mockPrepareFirstFactor).toHaveBeenCalledWith({
      strategy: "email_code",
      emailAddressId: "idn_1",
    });
    expect(await screen.findByText(/n\*\*\*@matrix-os\.com/)).toBeTruthy();

    fireEvent.changeText(screen.getByLabelText("Verification code"), "123456");
    fireEvent.press(screen.getByText("Verify and sign in"));

    await waitFor(() => {
      expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_1" });
    });
    expect(mockReplace).toHaveBeenCalledWith("/(drawer)");
  });

  it("keeps the user on the code step and shows why an incorrect code failed", async () => {
    mockAttemptFirstFactor.mockImplementationOnce(() =>
      Promise.reject({ errors: [{ longMessage: "Incorrect code. Try again." }] }),
    );
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "neo@matrix-os.com");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));
    await screen.findByLabelText("Verification code");

    fireEvent.changeText(screen.getByLabelText("Verification code"), "000000");
    fireEvent.press(screen.getByText("Verify and sign in"));

    expect(await screen.findByText("Incorrect code. Try again.")).toBeTruthy();
    expect(mockSetActive).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Verification code")).toBeTruthy();
  });

  it("does not blame the code when the session fails to activate after it verified", async () => {
    mockSetActive.mockImplementationOnce(() => Promise.reject(new Error("network down")));
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "neo@matrix-os.com");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));
    await screen.findByLabelText("Verification code");

    fireEvent.changeText(screen.getByLabelText("Verification code"), "123456");
    fireEvent.press(screen.getByText("Verify and sign in"));

    expect(
      await screen.findByText("We verified the code but could not start your session."),
    ).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("surfaces an unknown account without moving to the code step", async () => {
    mockCreate.mockImplementationOnce(() =>
      Promise.reject({
        errors: [{ code: "form_identifier_not_found", longMessage: "Couldn't find your account." }],
      }),
    );
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "ghost@matrix-os.com");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));

    expect(await screen.findByText("Couldn't find your account.")).toBeTruthy();
    expect(screen.queryByLabelText("Verification code")).toBeNull();
  });

  it("reports a bad computer URL as a URL problem, without starting a Clerk attempt", async () => {
    mockNormalizeGatewayUrl.mockImplementation(() => {
      throw new Error("Enter a valid Matrix OS URL.");
    });
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "neo@matrix-os.com");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));

    expect(await screen.findByText("Enter a valid Matrix OS URL.")).toBeTruthy();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it.each([
    ["Privacy Policy", "https://matrix-os.com/privacy"],
    ["Terms of Service", "https://matrix-os.com/terms"],
  ])("opens the %s from the consent line before signing in", (name, url) => {
    // App Review needs the privacy policy reachable in-app without an account.
    const openUrl = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    render(<SignInScreen />);

    fireEvent.press(screen.getByRole("link", { name }));

    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(url);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it.each(["Privacy Policy", "Terms of Service"])(
    "gives the %s link a 44pt target of its own instead of relying on hitSlop",
    (name) => {
      // hitSlop never reaches past the parent's bounds, and the consent row is
      // only as tall as its 18pt text, so the size has to be the link's own.
      render(<SignInScreen />);

      const link = screen.getByRole("link", { name });
      const style = StyleSheet.flatten(link.props.style);

      expect(style.minHeight).toBeGreaterThanOrEqual(44);
      expect(link.props.hitSlop).toBeUndefined();
    },
  );

  it("keeps the link targets clear of the consent sentence above them", () => {
    // A row pulled up over "By continuing, you agree to our" would let a tap
    // on that plain text open a legal page.
    render(<SignInScreen />);

    const row = StyleSheet.flatten(screen.getByTestId("sign-in-legal-links").props.style);
    const link = StyleSheet.flatten(
      screen.getByRole("link", { name: "Privacy Policy" }).props.style,
    );

    expect(row.marginTop ?? 0).toBeGreaterThanOrEqual(0);
    expect(link.marginTop ?? 0).toBeGreaterThanOrEqual(0);
  });

  it("returns to the email step so a typo can be corrected", async () => {
    render(<SignInScreen />);

    fireEvent.changeText(screen.getByLabelText("Email address"), "neo@matrix-os.com");
    fireEvent.press(screen.getByLabelText("Email me a code instead"));
    await screen.findByLabelText("Verification code");

    fireEvent.press(screen.getByText("Use a different email"));

    expect(screen.getByLabelText("Email address")).toBeTruthy();
    expect(screen.queryByLabelText("Verification code")).toBeNull();
  });
});
