import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { BackHandler, Linking } from "react-native";

const mockReplace = jest.fn();
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
}));

jest.mock("expo-auth-session", () => ({
  makeRedirectUri: () => "matrixos://sso-callback",
}));

jest.mock("expo-web-browser", () => ({
  maybeCompleteAuthSession: jest.fn(),
}));

// Apple has its own suite in sign-in-screen-apple.test.tsx; here it only needs to load.
jest.mock("expo-apple-authentication", () => ({
  isAvailableAsync: jest.fn(() => Promise.resolve(true)),
  signInAsync: jest.fn(),
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));

const mockStartSSOFlow = jest.fn();
const mockApplication = { applicationId: "com.matrixos.mobile" };
jest.mock("expo-application", () => ({ __esModule: true, get applicationId() { return mockApplication.applicationId; } }));
const mockSetActive = jest.fn(() => Promise.resolve());
const mockCreate = jest.fn();
const mockPrepareFirstFactor = jest.fn(() => Promise.resolve({ status: "needs_first_factor" }));
const mockAttemptFirstFactor = jest.fn((params: { strategy: string }) =>
  Promise.resolve({ status: "complete", createdSessionId: params.strategy === "password" ? "sess_pw" : "sess_code" }),
);

jest.mock("@clerk/clerk-expo", () => ({
  useAuth: () => ({ isSignedIn: false, getToken: jest.fn() }),
  useSSO: () => ({ startSSOFlow: mockStartSSOFlow }),
  useSignIn: () => ({
    isLoaded: true,
    setActive: mockSetActive,
    signIn: { create: mockCreate },
  }),
  useSignUp: () => ({ isLoaded: true, signUp: { create: jest.fn() } }),
}));

const mockNormalizeGatewayUrl = jest.fn((url: string) => url);
jest.mock("@/lib/storage", () => ({
  HOSTED_GATEWAY_URL: "https://app.matrix-os.com",
  getSelectedGatewayConnection: jest.fn(() => Promise.resolve({ url: "https://app.matrix-os.com" })),
  normalizeGatewayUrl: (url: string) => mockNormalizeGatewayUrl(url),
  saveSelectedGatewayUrl: jest.fn(() => Promise.resolve()),
}));

import SignInScreen from "../app/sign-in";

const EMAIL_CODE_FACTOR = { strategy: "email_code", emailAddressId: "idn_1", safeIdentifier: "a***@example.com" };

function attempt(factors: object[]) {
  return {
    status: "needs_first_factor",
    supportedFirstFactors: factors,
    prepareFirstFactor: mockPrepareFirstFactor,
    attemptFirstFactor: mockAttemptFirstFactor,
  };
}

function clerkError(code: string) {
  return { errors: [{ code, longMessage: "Whatever Clerk chose to say about it." }] };
}

const withPassword = () => attempt([{ strategy: "password" }, EMAIL_CODE_FACTOR]);
const withoutPassword = () => attempt([EMAIL_CODE_FACTOR]);

async function enterEmail(email = "alex@example.com") {
  fireEvent.press(screen.getByLabelText("Continue with email"));
  fireEvent.changeText(screen.getByLabelText("Email"), email);
  fireEvent.press(screen.getByLabelText("Continue"));
}

async function reachCodeStep() {
  mockCreate.mockImplementationOnce(() => Promise.resolve(withoutPassword()));
  render(<SignInScreen />);
  await enterEmail();
  await screen.findByLabelText("Verification code");
}

/** The steps on the native stack, bottom first. */
function stepNames() {
  return screen.getAllByTestId(/^sign-in-step-/).map((step) => String(step.props.testID).replace("sign-in-step-", ""));
}

/** Swipes the top step away from the left edge, as iOS reports it once the swipe lands. */
function swipeBack() {
  const top = screen.getAllByTestId(/^sign-in-step-/).at(-1);
  if (!top) throw new Error("No step is showing");
  fireEvent(top, "dismissed", { nativeEvent: { dismissCount: 1 } });
}

/** Presses Android's back button on the screen's latest handler. */
function pressBack() {
  const handler = jest.mocked(BackHandler.addEventListener).mock.calls.at(-1)?.[1];
  if (!handler) throw new Error("No back handler was registered");
  return handler({ type: "hardwareBackPress", timeStamp: Date.now() });
}

describe("SignInScreen", () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    mockApplication.applicationId = "com.matrixos.mobile";
    jest.clearAllMocks();
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.spyOn(BackHandler, "addEventListener");
    mockNormalizeGatewayUrl.mockImplementation((url: string) => url);
    mockCreate.mockImplementation(() => Promise.resolve(withPassword()));
  });

  afterEach(() => {
    warn.mockRestore();
    jest.useRealTimers();
  });

  describe("welcome", () => {
    it("names Matrix OS and offers every way in", () => {
      render(<SignInScreen />);

      expect(screen.getByText("Matrix OS")).toBeTruthy();
      expect(screen.getByText(/Your own computer in the cloud\./)).toBeTruthy();
      expect(screen.getByText("Sign in or create an account.")).toBeTruthy();
      for (const label of ["Continue with Apple", "Continue with Google", "Continue with GitHub", "Continue with email"]) {
        expect(screen.getByLabelText(label)).toBeTruthy();
      }
      expect(screen.getByRole("link", { name: "Connect your server" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Terms" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "Privacy Policy" })).toBeTruthy();
    });

    it("opens the self-hosted screen from its link", () => {
      render(<SignInScreen />);

      fireEvent.press(screen.getByRole("link", { name: "Connect your server" }));
      expect(mockPush).toHaveBeenCalledWith("/sign-in-computer");
    });

    it("shows Google working and holds the other ways in while it runs", async () => {
      mockStartSSOFlow.mockImplementationOnce(() => new Promise(() => undefined));
      render(<SignInScreen />);

      fireEvent.press(screen.getByLabelText("Continue with Google"));

      await waitFor(() =>
        expect(screen.getByLabelText("Continue with Google").props.accessibilityState).toMatchObject({ busy: true }),
      );
      for (const label of ["Continue with Apple", "Continue with GitHub", "Continue with email"]) {
        expect(screen.getByLabelText(label).props.accessibilityState).toMatchObject({ disabled: true });
      }
    });

    it("signs a Google account in and opens the app", async () => {
      mockStartSSOFlow.mockImplementationOnce(() =>
        Promise.resolve({ createdSessionId: "sess_google", setActive: mockSetActive, authSessionResult: { type: "success" } }),
      );
      render(<SignInScreen />);

      fireEvent.press(screen.getByLabelText("Continue with Google"));

      await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
      expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_google" });
    });

    it("refuses SSO from the wrong native binary before calling Clerk, and says why in place of the hint", async () => {
      mockApplication.applicationId = "com.matrixos.mobile.gmailpilot";
      render(<SignInScreen />);

      fireEvent.press(screen.getByLabelText("Continue with Google"));

      expect(await screen.findByText("Check the mobile OAuth redirect URL and try again.")).toBeTruthy();
      expect(screen.queryByText("Sign in or create an account.")).toBeNull();
      expect(mockStartSSOFlow).not.toHaveBeenCalled();
    });

    it("says new accounts are paused when a first-time GitHub sign-in cannot create one", async () => {
      mockStartSSOFlow.mockImplementationOnce(() => Promise.reject(clerkError("sign_up_mode_restricted")));
      render(<SignInScreen />);

      fireEvent.press(screen.getByLabelText("Continue with GitHub"));

      expect(await screen.findByText("New accounts are paused")).toBeTruthy();
      expect(screen.getByText("We can’t create new accounts from the app right now. Try again later.")).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Back to sign in"));
      expect(screen.getByText("Sign in or create an account.")).toBeTruthy();
    });

    it("sends a first-time Google account that needs more to the web", async () => {
      const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
      mockStartSSOFlow.mockImplementationOnce(() =>
        Promise.resolve({
          createdSessionId: null,
          setActive: mockSetActive,
          authSessionResult: { type: "success" },
          signUp: { status: "missing_requirements", missingFields: ["phone_number"], unverifiedFields: [], update: jest.fn() },
        }),
      );
      render(<SignInScreen />);

      fireEvent.press(screen.getByLabelText("Continue with Google"));

      expect(await screen.findByText("Finish creating your account")).toBeTruthy();
      expect(
        screen.getByText("Your Google account needs one more step. Finish on the web, then come back and sign in."),
      ).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Finish on the web"));
      expect(openURL).toHaveBeenCalledWith("https://app.matrix-os.com/sign-up");
      fireEvent.press(screen.getByLabelText("Back to sign in"));
      expect(screen.getByText("Sign in or create an account.")).toBeTruthy();
      openURL.mockRestore();
    });
  });

  describe("email", () => {
    it("asks for the email first, and goes back to the welcome screen", () => {
      render(<SignInScreen />);

      fireEvent.press(screen.getByLabelText("Continue with email"));

      expect(screen.getByRole("header", { name: "Continue with email" })).toBeTruthy();
      expect(screen.getByText("Enter the email you use for Matrix.")).toBeTruthy();
      expect(screen.getByLabelText("Email").props).toMatchObject({
        keyboardType: "email-address",
        autoCapitalize: "none",
        textContentType: "emailAddress",
      });
      fireEvent.press(screen.getByLabelText("Back"));
      expect(screen.getByText("Sign in or create an account.")).toBeTruthy();
    });

    it("keeps Continue disabled until there is an email", () => {
      render(<SignInScreen />);
      fireEvent.press(screen.getByLabelText("Continue with email"));

      expect(screen.getByLabelText("Continue").props.accessibilityState).toMatchObject({ disabled: true });
      fireEvent.changeText(screen.getByLabelText("Email"), "alex@example.com");
      expect(screen.getByLabelText("Continue").props.accessibilityState).toMatchObject({ disabled: false });
    });

    it("asks for the password of an account that has one, and signs in with it", async () => {
      render(<SignInScreen />);
      await enterEmail("Alex@Example.com");

      expect(await screen.findByRole("header", { name: "Enter your password" })).toBeTruthy();
      expect(mockCreate).toHaveBeenCalledWith({ identifier: "alex@example.com" });
      expect(screen.getByText("alex@example.com")).toBeTruthy();
      expect(mockPrepareFirstFactor).not.toHaveBeenCalled();

      fireEvent.changeText(screen.getByLabelText("Password"), "hunter2");
      fireEvent.press(screen.getByLabelText("Sign in"));

      await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
      expect(mockAttemptFirstFactor).toHaveBeenCalledWith({ strategy: "password", password: "hunter2" });
      expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_pw" });
    });

    it("says a wrong password is wrong under the field and stays on the step", async () => {
      mockAttemptFirstFactor.mockImplementationOnce(() => Promise.reject(clerkError("form_password_incorrect")));
      render(<SignInScreen />);
      await enterEmail();
      await screen.findByLabelText("Password");

      fireEvent.changeText(screen.getByLabelText("Password"), "nope");
      fireEvent.press(screen.getByLabelText("Sign in"));

      expect(await screen.findByText("That password isn’t right. Try again or email yourself a code.")).toBeTruthy();
      expect(screen.getByLabelText("Password")).toBeTruthy();
      expect(mockSetActive).not.toHaveBeenCalled();
    });

    it("goes back to the email from the password step with Change", async () => {
      render(<SignInScreen />);
      await enterEmail();
      await screen.findByLabelText("Password");

      fireEvent.press(screen.getByRole("link", { name: "Change" }));

      expect(screen.getByLabelText("Email").props.value).toBe("alex@example.com");
    });

    it("emails a code instead of the password on request", async () => {
      render(<SignInScreen />);
      await enterEmail();
      await screen.findByLabelText("Password");

      fireEvent.press(screen.getByLabelText("Email me a code instead"));

      expect(await screen.findByLabelText("Verification code")).toBeTruthy();
      expect(mockPrepareFirstFactor).toHaveBeenCalledWith({ strategy: "email_code", emailAddressId: "idn_1" });
    });

    it("emails a code straight away to an account without a password", async () => {
      await reachCodeStep();

      expect(screen.getByRole("header", { name: "Check your email" })).toBeTruthy();
      expect(screen.getByText("We sent a 6-digit code to a***@example.com.")).toBeTruthy();
      expect(mockPrepareFirstFactor).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText("Verify and sign in").props.accessibilityState).toMatchObject({ disabled: true });
    });

    it("verifies the code as soon as the sixth digit is in", async () => {
      await reachCodeStep();

      fireEvent.changeText(screen.getByLabelText("Verification code"), "482615");

      await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/"));
      expect(mockAttemptFirstFactor).toHaveBeenCalledWith({ strategy: "email_code", code: "482615" });
      expect(mockSetActive).toHaveBeenCalledWith({ session: "sess_code" });
    });

    it("says a wrong code is wrong and clears the error once the code changes", async () => {
      mockAttemptFirstFactor.mockImplementationOnce(() => Promise.reject(clerkError("form_code_incorrect")));
      await reachCodeStep();

      fireEvent.changeText(screen.getByLabelText("Verification code"), "123450");

      expect(await screen.findByText("That code isn’t right. Check the email and try again.")).toBeTruthy();
      fireEvent.changeText(screen.getByLabelText("Verification code"), "12345");
      expect(screen.queryByText("That code isn’t right. Check the email and try again.")).toBeNull();
    });

    it("offers a new code in place of verifying once the code has expired", async () => {
      mockAttemptFirstFactor.mockImplementationOnce(() => Promise.reject(clerkError("verification_expired")));
      await reachCodeStep();

      fireEvent.changeText(screen.getByLabelText("Verification code"), "123450");

      expect(await screen.findByText("This code has expired. Send a new one.")).toBeTruthy();
      expect(screen.queryByLabelText("Verify and sign in")).toBeNull();
      expect(screen.queryByLabelText(/^Resend code/)).toBeNull();
      fireEvent.press(screen.getByLabelText("Send a new code"));
      await waitFor(() => expect(mockPrepareFirstFactor).toHaveBeenCalledTimes(2));
      expect(screen.getByLabelText("Verification code").props.value).toBe("");
      expect(screen.queryByText("This code has expired. Send a new one.")).toBeNull();
    });

    it("stops verifying after too many attempts", async () => {
      mockAttemptFirstFactor.mockImplementationOnce(() => Promise.reject(clerkError("too_many_requests")));
      await reachCodeStep();

      fireEvent.changeText(screen.getByLabelText("Verification code"), "123450");

      expect(await screen.findByText("Too many attempts. Wait a few minutes, then try again.")).toBeTruthy();
      expect(screen.getByLabelText("Verify and sign in").props.accessibilityState).toMatchObject({ disabled: true });
      expect(screen.queryByLabelText(/^Resend code/)).toBeNull();
      fireEvent.changeText(screen.getByLabelText("Verification code"), "12345");
      expect(screen.getByText("Too many attempts. Wait a few minutes, then try again.")).toBeTruthy();
    });

    it("lets a new code be sent 30 seconds after the last one", async () => {
      jest.useFakeTimers();
      await reachCodeStep();

      expect(screen.getByLabelText("Resend code in 30s").props.accessibilityState).toMatchObject({ disabled: true });
      act(() => jest.advanceTimersByTime(6_000));
      expect(screen.getByLabelText("Resend code in 24s")).toBeTruthy();
      act(() => jest.advanceTimersByTime(24_000));

      const resend = screen.getByLabelText("Resend code");
      expect(resend.props.accessibilityState).toMatchObject({ disabled: false });
      fireEvent.press(resend);
      await waitFor(() => expect(mockPrepareFirstFactor).toHaveBeenCalledTimes(2));
      expect(await screen.findByLabelText("Resend code in 30s")).toBeTruthy();
    });

    it("returns to the email step from the code step, keeping the address", async () => {
      await reachCodeStep();

      fireEvent.press(screen.getByLabelText("Use a different email"));

      expect(screen.getByLabelText("Email").props.value).toBe("alex@example.com");
    });

    it("says when no account uses the email, under the field", async () => {
      mockCreate.mockImplementationOnce(() => Promise.reject(clerkError("form_identifier_not_found")));
      render(<SignInScreen />);

      await enterEmail("nobody@example.com");

      expect(await screen.findByText("We couldn’t find an account with that email.")).toBeTruthy();
      expect(screen.getByLabelText("Email")).toBeTruthy();
    });

    it("refuses email sign-in from the wrong native binary before calling Clerk", async () => {
      mockApplication.applicationId = "com.matrixos.mobile.gmailpilot";
      render(<SignInScreen />);

      await enterEmail();

      expect(await screen.findByText("Mobile connection unavailable")).toBeTruthy();
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it("refuses a saved code attempt under the wrong native target", async () => {
      await reachCodeStep();
      mockApplication.applicationId = "com.matrixos.mobile.gmailpilot";

      fireEvent.changeText(screen.getByLabelText("Verification code"), "123456");

      expect(await screen.findByText("Mobile connection unavailable")).toBeTruthy();
      expect(mockAttemptFirstFactor).not.toHaveBeenCalled();
      expect(mockSetActive).not.toHaveBeenCalled();
    });

    it("reports a bad computer URL as a URL problem, without starting a Clerk attempt", async () => {
      mockNormalizeGatewayUrl.mockImplementation(() => {
        throw new Error("Enter a valid Matrix OS URL.");
      });
      render(<SignInScreen />);

      await enterEmail();

      expect(await screen.findByText("Enter a valid Matrix OS URL.")).toBeTruthy();
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it("does not start a second lookup when the keyboard submits again mid-flight", async () => {
      mockCreate.mockImplementationOnce(() => new Promise(() => undefined));
      render(<SignInScreen />);
      fireEvent.press(screen.getByLabelText("Continue with email"));
      fireEvent.changeText(screen.getByLabelText("Email"), "alex@example.com");

      fireEvent(screen.getByLabelText("Email"), "submitEditing");
      fireEvent(screen.getByLabelText("Email"), "submitEditing");

      await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    });

    it("does not blame the code when the session fails to start after it verified", async () => {
      mockSetActive.mockImplementationOnce(() => Promise.reject(new Error("network")));
      await reachCodeStep();

      fireEvent.changeText(screen.getByLabelText("Verification code"), "123456");

      expect(await screen.findByText("We verified the code but could not start your session.")).toBeTruthy();
      expect(mockReplace).not.toHaveBeenCalled();
    });

    it("steps back with the Android back button, then leaves the welcome screen to the system", async () => {
      await reachCodeStep();

      act(() => {
        expect(pressBack()).toBe(true);
      });
      expect(screen.getByLabelText("Email")).toBeTruthy();
      act(() => {
        expect(pressBack()).toBe(true);
      });
      expect(screen.getByText("Sign in or create an account.")).toBeTruthy();
      expect(pressBack()).toBe(false);
    });

    it("shows the address it signs in as on the password step, with a way to change it", async () => {
      render(<SignInScreen />);
      await enterEmail();

      const subtitle = await screen.findByTestId("sign-in-password-subtitle");
      expect(within(subtitle).getByText("alex@example.com")).toBeTruthy();
      expect(within(subtitle).getByRole("link", { name: "Change" })).toBeTruthy();
    });
  });

  // Each step is its own screen on a native stack, so it slides in like any
  // pushed page and, on iOS, a swipe from the left edge goes back one step.
  describe("steps", () => {
    it("pushes each step over the one before it", async () => {
      render(<SignInScreen />);
      expect(stepNames()).toEqual(["welcome"]);

      await enterEmail();
      await screen.findByLabelText("Password");

      expect(stepNames()).toEqual(["welcome", "email", "password"]);
    });

    it("goes back one step at a time when the top step is swiped away", async () => {
      render(<SignInScreen />);
      await enterEmail();
      await screen.findByLabelText("Password");
      fireEvent.press(screen.getByLabelText("Email me a code instead"));
      await screen.findByLabelText("Verification code");
      expect(stepNames()).toEqual(["welcome", "email", "password", "code"]);

      act(() => swipeBack());
      expect(stepNames()).toEqual(["welcome", "email", "password"]);
      act(() => swipeBack());
      expect(stepNames()).toEqual(["welcome", "email"]);
      expect(screen.getByLabelText("Email").props.value).toBe("alex@example.com");
      act(() => swipeBack());
      expect(stepNames()).toEqual(["welcome"]);
    });

    it("swipes from the code straight back to the email for an account without a password", async () => {
      await reachCodeStep();
      expect(stepNames()).toEqual(["welcome", "email", "code"]);

      act(() => swipeBack());

      expect(stepNames()).toEqual(["welcome", "email"]);
    });

    it("offers the edge swipe on every step but the first, and hides covered steps from screen readers", async () => {
      render(<SignInScreen />);
      await enterEmail();
      await screen.findByLabelText("Password");

      const [welcome, email, password] = screen.getAllByTestId(/^sign-in-step-/);
      expect(welcome.props.gestureEnabled).toBe(false);
      expect(email.props.gestureEnabled).toBe(true);
      expect(password.props.gestureEnabled).toBe(true);
      expect(welcome.props["aria-hidden"]).toBe(true);
      expect(email.props["aria-hidden"]).toBe(true);
      expect(password.props["aria-hidden"]).toBe(false);
    });
  });
});
