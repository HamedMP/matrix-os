import { fireEvent, render, screen, within } from "@testing-library/react-native";
import { Platform } from "react-native";

import { JourneyGate } from "../components/JourneyGate";
import { journeyScreenEnter, journeyScreenExit } from "../components/journey/journey-motion";
import { FREE_PLAN_INCLUDES } from "../lib/free-plan-includes";
import { PROVISION_START_MESSAGES, type JourneyFetchResult, type MobileJourneyState } from "../lib/journey";

jest.mock("@expo/ui/swift-ui", () => require("./account-menu-test-utils").swiftUiMenuMock());
jest.mock("@expo/ui/swift-ui/modifiers", () => require("./account-menu-test-utils").swiftUiModifiersMock());

function ok(journey: Partial<MobileJourneyState>): JourneyFetchResult {
  return {
    status: "ok",
    journey: { phase: "plan_required", detail: "detail", nextAction: { kind: "open_plans" }, ...journey } as MobileJourneyState,
  };
}

const freeStart = ok({ phase: "install_choices_required", detail: "Set up your free Matrix computer.", nextAction: { kind: "start_provision" } });
const retryable = ok({ phase: "provisioning_failed", failure: { retryable: true, attempt: 1 } });
const SUPPORT = "mailto:support@matrix-os.com";

function handlers() {
  return {
    onRetry: jest.fn(),
    onRefresh: jest.fn(),
    onSignOut: jest.fn(),
    onOpenUrl: jest.fn(),
    onDeleteAccount: jest.fn(),
  };
}

function menuItems() {
  return within(screen.getByTestId("ios-menu"))
    .queryAllByRole("menuitem")
    .map((item) => item.props.accessibilityLabel);
}

describe("JourneyGate", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("waits on the startup screen before the first result, as every launch wait does", () => {
    render(<JourneyGate result={null} {...handlers()} />);

    expect(screen.getByTestId("journey-loading")).toBeTruthy();
    expect(screen.getByTestId("startup-screen")).toBeTruthy();
  });

  describe("free computer", () => {
    it("offers a free computer with what it includes, and starts it from Set up", () => {
      const actions = handlers();
      render(<JourneyGate result={freeStart} {...actions} />);

      expect(screen.getByRole("header", { name: "Set up your free computer" })).toBeTruthy();
      expect(screen.getByText("Your account is ready. No card needed.")).toBeTruthy();
      for (const line of FREE_PLAN_INCLUDES) expect(screen.getByText(line)).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Set up"));
      expect(actions.onRetry).toHaveBeenCalledTimes(1);
    });

    it("leaves paid plans out until they can be bought in the app", () => {
      render(<JourneyGate result={freeStart} {...handlers()} />);

      expect(screen.queryByText(/paid plan/i)).toBeNull();
      expect(screen.queryByText(/pricing|subscribe|upgrade|buy|purchase|matrix-os\.com/i)).toBeNull();
    });

    it("shows a spinner on Set up while the start is on its way", () => {
      render(<JourneyGate result={freeStart} {...handlers()} working />);

      expect(screen.getByTestId("journey-start").props.accessibilityState).toMatchObject({ busy: true });
    });

    it("says why a start was refused and offers to try again", () => {
      const actions = handlers();
      render(<JourneyGate result={freeStart} {...actions} setupError={PROVISION_START_MESSAGES.throttled} />);

      expect(screen.getByText(PROVISION_START_MESSAGES.throttled)).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Try again"));
      expect(actions.onRetry).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["a first start", freeStart],
      ["a retry", retryable],
    ])("says free computers are full when %s is refused for capacity", (_name, result) => {
      const actions = handlers();
      render(<JourneyGate result={result} {...actions} setupError={PROVISION_START_MESSAGES.capacityFull} />);

      expect(screen.getByRole("header", { name: "Free computers are at capacity" })).toBeTruthy();
      expect(screen.getByText("Your account is ready. Try again in a few minutes.")).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Try again"));
      expect(actions.onRetry).toHaveBeenCalledTimes(1);
    });

    it("says free computers are invite-only when the platform reports no invite", () => {
      const actions = handlers();
      render(<JourneyGate result={ok({ phase: "plan_required", freePlan: { status: "invite_required" } })} {...actions} />);

      expect(screen.getByRole("header", { name: "Free computers are invite-only for now" })).toBeTruthy();
      expect(
        screen.getByText("Your account is ready. Check again later, or sign in with the account your invite was sent to."),
      ).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Check again"));
      fireEvent.press(screen.getByLabelText("Use another account"));
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
      expect(actions.onSignOut).toHaveBeenCalledTimes(1);
      expect(actions.onRetry).not.toHaveBeenCalled();
    });

    it("waits with one spinner while the computer builds, with no stages", () => {
      render(
        <JourneyGate
          result={ok({ phase: "provisioning", progress: { stage: "booting", startedAt: "x" }, nextAction: { kind: "wait" } })}
          {...handlers()}
        />,
      );

      expect(screen.getByRole("progressbar", { name: "Building your computer" })).toBeTruthy();
      expect(
        screen.getByText("This can take a few minutes. It keeps building if you close the app, and opens here when it’s ready."),
      ).toBeTruthy();
      expect(screen.queryByText(/Booting/)).toBeNull();
    });

    it("says an existing computer is starting, with no build wording and no time since it was first built", () => {
      const detail = "Restarting your Matrix computer…";
      render(
        <JourneyGate
          result={ok({
            phase: "provisioning",
            detail,
            progress: { stage: "finalizing", startedAt: "2026-12-01T00:00:00.000Z" },
            nextAction: { kind: "wait" },
          })}
          {...handlers()}
        />,
      );

      expect(screen.getByRole("progressbar", { name: "Starting your computer" })).toBeTruthy();
      expect(screen.getByText("It opens here when it’s ready. You can close the app while you wait.")).toBeTruthy();
      expect(screen.queryByText(/build|minute|hour|day|December|2026/i)).toBeNull();
      expect(screen.queryByText(detail)).toBeNull();
    });

    it.each(["first_run", "ready"] as const)("says it is connecting while a %s computer opens", (phase) => {
      render(<JourneyGate result={ok({ phase })} {...handlers()} />);

      expect(screen.getByRole("progressbar", { name: "Connecting to your computer" })).toBeTruthy();
      expect(screen.getByText("This only takes a few seconds.")).toBeTruthy();
    });
  });

  describe("failed setup", () => {
    it("offers to try again, or support, when a retry may work", () => {
      const actions = handlers();
      render(<JourneyGate result={retryable} {...actions} />);

      expect(screen.getByRole("header", { name: "Setup didn’t finish" })).toBeTruthy();
      expect(screen.getByTestId("journey-setup-failed-badge")).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Try again"));
      fireEvent.press(screen.getByTestId("journey-support"));
      expect(actions.onRetry).toHaveBeenCalledTimes(1);
      expect(actions.onOpenUrl).toHaveBeenCalledWith(SUPPORT);
    });

    it("says why a retry was refused", () => {
      render(<JourneyGate result={retryable} {...handlers()} setupError={PROVISION_START_MESSAGES.throttled} />);

      expect(screen.getByText(PROVISION_START_MESSAGES.throttled)).toBeTruthy();
    });

    it("offers support and a re-check, never a retry, once a retry won't fix it", () => {
      const actions = handlers();
      render(<JourneyGate result={ok({ phase: "provisioning_failed", failure: { retryable: false, attempt: 3 } })} {...actions} />);

      expect(screen.getByRole("header", { name: "Setup needs attention" })).toBeTruthy();
      expect(screen.queryByLabelText("Try again")).toBeNull();
      fireEvent.press(screen.getByTestId("journey-support"));
      fireEvent.press(screen.getByLabelText("Check again"));
      expect(actions.onOpenUrl).toHaveBeenCalledWith(SUPPORT);
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
      expect(actions.onRetry).not.toHaveBeenCalled();
    });
  });

  describe("a paid account without a computer", () => {
    it("sends the install choices to the web with a re-check, instead of an endless spinner", () => {
      const actions = handlers();
      render(
        <JourneyGate
          result={ok({ phase: "install_choices_required", nextAction: { kind: "choose_default_installs" } })}
          {...actions}
        />,
      );

      expect(screen.getByRole("header", { name: "Finish setup on the web" })).toBeTruthy();
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.queryByRole("link")).toBeNull();
      fireEvent.press(screen.getByLabelText("Check again"));
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
      expect(actions.onOpenUrl).not.toHaveBeenCalled();
    });

    it("waits while a payment settles", () => {
      render(<JourneyGate result={ok({ phase: "payment_settling", settling: { since: "x", delayed: false } })} {...handlers()} />);

      expect(screen.getByRole("progressbar", { name: "Activating your subscription" })).toBeTruthy();
    });

    it("offers support when a payment is slow to settle", () => {
      const actions = handlers();
      render(<JourneyGate result={ok({ phase: "payment_settling", settling: { since: "x", delayed: true } })} {...actions} />);

      expect(screen.getByRole("header", { name: "Taking longer than expected" })).toBeTruthy();
      expect(screen.queryByRole("progressbar")).toBeNull();
      fireEvent.press(screen.getByTestId("journey-support"));
      expect(actions.onOpenUrl).toHaveBeenCalledWith(SUPPORT);
    });
  });

  describe("recovery", () => {
    it("re-checks the connection, and never starts setup, from Can’t reach Matrix", () => {
      const actions = handlers();
      render(<JourneyGate result={{ status: "unreachable" }} {...actions} />);

      expect(screen.getByRole("header", { name: "Can’t reach Matrix" })).toBeTruthy();
      expect(screen.getByText("Check your internet connection, then try again.")).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Try again"));
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
      expect(actions.onRetry).not.toHaveBeenCalled();
    });

    it.each([
      ["the session expired", { status: "unauthorized" } as JourneyFetchResult],
      ["the session has no account", ok({ phase: "account_required" })],
    ])("asks to sign in again when %s, saying nothing was lost", (_name, result) => {
      const actions = handlers();
      render(<JourneyGate result={result} {...actions} />);

      expect(screen.getByRole("header", { name: "Please sign in again" })).toBeTruthy();
      expect(screen.getByText("Your session ended. Your computer, chats and apps are safe.")).toBeTruthy();
      expect(screen.queryByTestId("ios-menu")).toBeNull();
      fireEvent.press(screen.getByLabelText("Sign in again"));
      expect(actions.onSignOut).toHaveBeenCalledTimes(1);
    });
  });

  it("says so and offers a way on when it does not know the account's setup state", () => {
    const actions = handlers();
    render(<JourneyGate result={{ status: "unrecognized" }} {...actions} />);

    expect(screen.getByRole("header", { name: "We can’t show your setup" })).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    fireEvent.press(screen.getByLabelText("Try again"));
    fireEvent.press(screen.getByTestId("journey-support"));
    expect(actions.onRefresh).toHaveBeenCalledTimes(1);
    expect(actions.onOpenUrl).toHaveBeenCalledWith(SUPPORT);
    expect(actions.onRetry).not.toHaveBeenCalled();
    expect(menuItems()).toEqual(["Contact support", "Sign out", "Delete account"]);
  });

  describe("account menu", () => {
    it.each([
      ["set up", freeStart],
      ["building", ok({ phase: "provisioning", nextAction: { kind: "wait" } })],
      ["starting", ok({ phase: "provisioning", progress: { stage: "finalizing", startedAt: "x" }, nextAction: { kind: "wait" } })],
      ["failed setup", retryable],
      ["no plan", ok({ phase: "plan_required" })],
    ])("offers support, sign out and deletion on the %s screen", (_name, result) => {
      const actions = handlers();
      render(<JourneyGate result={result} {...actions} />);

      expect(menuItems()).toEqual(["Contact support", "Sign out", "Delete account"]);
      fireEvent.press(screen.getByLabelText("Delete account"));
      fireEvent.press(screen.getByLabelText("Sign out"));
      expect(actions.onDeleteAccount).toHaveBeenCalledTimes(1);
      expect(actions.onSignOut).toHaveBeenCalledTimes(1);
    });

    it("leaves deletion out while Matrix can’t be reached", () => {
      render(<JourneyGate result={{ status: "unreachable" }} {...handlers()} />);

      expect(menuItems()).toEqual(["Contact support", "Sign out"]);
    });
  });

  describe("no active plan", () => {
    const PLANS_URL = "https://app.matrix-os.com/?plans=1";
    const planRequired = () => ok({ phase: "plan_required", nextAction: { kind: "open_plans", url: PLANS_URL } });

    it.each(["ios", "android"] as const)("shows neutral copy with no purchase call to action on %s", (os) => {
      jest.replaceProperty(Platform, "OS", os);
      const actions = handlers();
      render(<JourneyGate result={planRequired()} {...actions} />);

      expect(screen.getByRole("header", { name: "No active plan" })).toBeTruthy();
      expect(screen.queryByText(/pricing|choose|website|browser|subscribe|upgrade|buy|purchase|matrix-os\.com/i)).toBeNull();
      fireEvent.press(screen.getByLabelText("Check again"));
      fireEvent.press(screen.getByLabelText("Use another account"));
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
      expect(actions.onSignOut).toHaveBeenCalledTimes(1);
      expect(actions.onOpenUrl).not.toHaveBeenCalled();
    });

    it("opens plans from the web build, which may link to them", () => {
      jest.replaceProperty(Platform, "OS", "web");
      const actions = handlers();
      render(<JourneyGate result={planRequired()} {...actions} />);

      expect(screen.getByRole("header", { name: "Choose your plan" })).toBeTruthy();
      fireEvent.press(screen.getByLabelText("View plans"));
      expect(actions.onOpenUrl).toHaveBeenCalledWith(PLANS_URL);
    });

    it("always offers Check again in the web build, even without a plans URL", () => {
      jest.replaceProperty(Platform, "OS", "web");
      const actions = handlers();
      render(<JourneyGate result={ok({ phase: "plan_required", nextAction: { kind: "open_plans" } })} {...actions} />);

      expect(screen.queryByLabelText("View plans")).toBeNull();
      fireEvent.press(screen.getByLabelText("Check again"));
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
    });
  });

  // The phase changes under the user (a build finishes, a payment clears), so
  // one screen fades into the next instead of cutting to it. A poll that brings
  // the same screen back leaves it alone, or it would flash every 5 seconds.
  describe("paid plans in the App Store build (spec 2796)", () => {
    const capacity = { result: freeStart, setupError: PROVISION_START_MESSAGES.capacityFull };
    const inviteOnly = ok({ phase: "plan_required", freePlan: { status: "invite_required" } });

    it.each([
      ["3.1 set up your free computer", freeStart, null, "See paid plans", ["Set up", "See paid plans"]],
      ["3.4 free computers at capacity", capacity.result, capacity.setupError, "Choose a paid plan", ["Try again", "Choose a paid plan"]],
      ["3.7 invite-only", inviteOnly, null, "Choose a paid plan", ["Check again", "Choose a paid plan", "Use another account"]],
      ["no active plan", ok({ phase: "plan_required" }), null, "Choose a plan", ["Choose a plan", "Check again", "Use another account"]],
    ] as const)("%s opens the plans from %s", (_name, result, setupError, label, buttons) => {
      const actions = handlers();
      const onOpenPlans = jest.fn();
      render(<JourneyGate result={result} setupError={setupError} {...actions} onOpenPlans={onOpenPlans} />);

      const actionArea = screen.getByTestId(/-actions$/);
      expect(within(actionArea).getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(buttons);
      fireEvent.press(screen.getByLabelText(label));
      expect(onOpenPlans).toHaveBeenCalledTimes(1);
      expect(actions.onRetry).not.toHaveBeenCalled();
    });

    it("says an App Store plan ended, in place of 'No active plan', with the same ways on", () => {
      const actions = handlers();
      const onOpenPlans = jest.fn();
      const endedPlan = { title: "Your Builder plan has ended", body: "The subscription ended. Your computer is paused until you subscribe again." };
      render(<JourneyGate result={ok({ phase: "plan_required" })} {...actions} endedPlan={endedPlan} onOpenPlans={onOpenPlans} />);

      expect(screen.getByRole("header", { name: endedPlan.title })).toBeTruthy();
      expect(screen.getByText(endedPlan.body)).toBeTruthy();
      expect(screen.queryByText("No active plan")).toBeNull();
      const actionArea = screen.getByTestId(/-actions$/);
      expect(within(actionArea).getAllByRole("button").map((button) => button.props.accessibilityLabel))
        .toEqual(["Choose a plan", "Check again", "Use another account"]);
      fireEvent.press(screen.getByLabelText("Choose a plan"));
      expect(onOpenPlans).toHaveBeenCalledTimes(1);
    });

    it("offers no plan where purchases are off, as on Android", () => {
      render(<JourneyGate result={freeStart} {...handlers()} />);
      expect(screen.queryByLabelText("See paid plans")).toBeNull();
      render(<JourneyGate result={ok({ phase: "plan_required" })} {...handlers()} />);
      expect(screen.queryByLabelText("Choose a plan")).toBeNull();
    });

    it("sets up a paid computer without the free plan's offer", () => {
      const actions = handlers();
      render(<JourneyGate result={freeStart} {...actions} paidPlan onOpenPlans={jest.fn()} />);

      expect(screen.getByRole("header", { name: "Set up your computer" })).toBeTruthy();
      expect(screen.getByText("Your plan is active. Set up your computer to start using it.")).toBeTruthy();
      expect(screen.queryByTestId("free-plan-includes")).toBeNull();
      expect(screen.queryByLabelText("See paid plans")).toBeNull();
      fireEvent.press(screen.getByLabelText("Set up"));
      expect(actions.onRetry).toHaveBeenCalledTimes(1);
    });

    it("asks to check again when the region step cannot be shown", () => {
      const actions = handlers();
      render(<JourneyGate result={ok({ phase: "install_choices_required", nextAction: { kind: "choose_region" } })} {...actions} />);

      expect(screen.getByRole("header", { name: "Choose where your computer runs" })).toBeTruthy();
      fireEvent.press(screen.getByLabelText("Check again"));
      expect(actions.onRefresh).toHaveBeenCalledTimes(1);
    });
  });

  describe("moving between screens", () => {
    const building = () => ok({ phase: "provisioning", nextAction: { kind: "wait" } });
    const connecting = ok({ phase: "ready" });
    const fade = () => screen.getByTestId("journey-screen-fade");
    const fadeSettings = () => screen.getByTestId("layout-animation-config");

    it("shows the first screen as it is, without fading it in", () => {
      render(<JourneyGate result={building()} {...handlers()} />);

      expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
      expect(fadeSettings().props.skipEntering).toBe(true);
      expect(within(fadeSettings()).getByTestId("journey-screen-fade")).toBeTruthy();
    });

    // Only the first screen may skip its fade: the settings stay mounted, so
    // every screen after it fades in.
    it("fades the next screen in and the last one out when the phase moves on", () => {
      const actions = handlers();
      render(<JourneyGate result={building()} {...actions} />);
      const settings = fadeSettings();

      screen.rerender(<JourneyGate result={connecting} {...actions} />);

      expect(screen.getByRole("header", { name: "Connecting to your computer" })).toBeTruthy();
      expect(screen.queryByRole("header", { name: "Building your computer" })).toBeNull();
      expect(fadeSettings()).toBe(settings);
      expect(fade().props.entering).toBe(journeyScreenEnter);
      expect(fade().props.exiting).toBe(journeyScreenExit);
    });

    it("fades the first answer in over the startup wait", () => {
      const actions = handlers();
      render(<JourneyGate result={null} {...actions} />);
      const settings = fadeSettings();

      screen.rerender(<JourneyGate result={building()} {...actions} />);

      expect(screen.getByRole("header", { name: "Building your computer" })).toBeTruthy();
      expect(fadeSettings()).toBe(settings);
      expect(fade().props.entering).toBe(journeyScreenEnter);
    });

    it("keeps the screen in place when a poll brings the same phase back", () => {
      const actions = handlers();
      render(<JourneyGate result={building()} {...actions} />);
      const before = fade();

      screen.rerender(<JourneyGate result={building()} {...actions} />);

      expect(fade()).toBe(before);
    });
  });
});
