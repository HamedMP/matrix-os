import { cleanup, fireEvent, render, screen, within } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { Linking, Text } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { AuthField } from "../components/auth/AuthField";
import { AuthFormScreen } from "../components/auth/AuthFormScreen";
import { AuthLegalNotice } from "../components/auth/AuthLegalNotice";
import { AuthStatusScreen } from "../components/auth/AuthStatusScreen";
import { AuthTextLink } from "../components/auth/AuthTextLink";
import { Icon } from "../components/ui/Icon";
import { IconTile } from "../components/ui/IconTile";
import { AlertIcon, BackIcon, ComputerIcon } from "../components/ui/icons";
import { TextField } from "../components/ui/TextField";

import { flat } from "./ui-test-utils";

// An iPhone's insets, so positions can be read against the Figma frames.
const IPHONE = { top: 54, right: 0, bottom: 34, left: 0 };

function renderOnPhone(element: ReactElement) {
  return render(<SafeAreaInsetsContext.Provider value={IPHONE}>{element}</SafeAreaInsetsContext.Provider>);
}

describe("AuthFormScreen", () => {
  afterEach(cleanup);

  it("puts a back button below the status bar and the form 66pt below it, 20pt from the edges", () => {
    const onBack = jest.fn();
    renderOnPhone(
      <AuthFormScreen testID="form" title="Continue with email" subtitle="Enter the email you use for Matrix." onBack={onBack}>
        <Text>fields</Text>
      </AuthFormScreen>,
    );

    const back = screen.getByLabelText("Back");
    expect(back.props.accessibilityRole).toBe("button");
    expect(within(back).UNSAFE_getByType(Icon).props).toMatchObject({ icon: BackIcon, size: 24 });
    fireEvent.press(back);
    expect(onBack).toHaveBeenCalledTimes(1);

    expect(flat(screen.getByTestId("form-body"))).toMatchObject({ paddingTop: 120, paddingHorizontal: 20, gap: 24 });
  });

  it("sets the title in 24pt semibold and the subtitle in 14pt secondary text", () => {
    renderOnPhone(
      <AuthFormScreen title="Continue with email" subtitle="Enter the email you use for Matrix." onBack={jest.fn()}>
        <Text>fields</Text>
      </AuthFormScreen>,
    );

    const title = screen.getByText("Continue with email");
    expect(title.props.accessibilityRole).toBe("header");
    expect(flat(title)).toMatchObject({ fontFamily: "Geist_600SemiBold", fontSize: 24, lineHeight: 32, color: "#242323" });
    expect(flat(screen.getByText("Enter the email you use for Matrix."))).toMatchObject({
      fontFamily: "Geist_400Regular",
      fontSize: 14,
      lineHeight: 20,
      color: "#635F5F",
    });
    expect(screen.getByText("fields")).toBeTruthy();
  });

  it("has no back button when there is nowhere to go back to", () => {
    renderOnPhone(
      <AuthFormScreen title="Verify your email" subtitle="x" onBack={null}>
        <Text>fields</Text>
      </AuthFormScreen>,
    );

    expect(screen.queryByLabelText("Back")).toBeNull();
  });
});

describe("AuthStatusScreen", () => {
  afterEach(cleanup);

  it("centres a 56pt badge, the title and the body 176pt below the status bar", () => {
    renderOnPhone(
      <AuthStatusScreen testID="status" icon={ComputerIcon} title="Set up your free computer" body="Your account is ready. No card needed." />,
    );

    expect(flat(screen.getByTestId("status-content"))).toMatchObject({ paddingTop: 230, alignItems: "center", gap: 20 });
    expect(screen.UNSAFE_getByType(IconTile).props).toMatchObject({ icon: ComputerIcon, size: 56, tone: "default" });
    const title = screen.getByText("Set up your free computer");
    expect(title.props.accessibilityRole).toBe("header");
    expect(flat(title)).toMatchObject({ fontSize: 24, lineHeight: 32, textAlign: "center", color: "#242323" });
    expect(flat(screen.getByText("Your account is ready. No card needed."))).toMatchObject({
      fontSize: 14,
      lineHeight: 20,
      textAlign: "center",
      color: "#635F5F",
    });
  });

  it("draws a failure in the danger tone", () => {
    renderOnPhone(<AuthStatusScreen icon={AlertIcon} tone="danger" title="Setup didn’t finish" body="x" />);

    expect(screen.UNSAFE_getByType(IconTile).props.tone).toBe("danger");
  });

  it("turns the badge into a spinner while something is in progress", () => {
    renderOnPhone(<AuthStatusScreen testID="status" busy title="Building your computer" body="x" />);

    expect(screen.queryByTestId("status-badge")).toBeNull();
    const spinner = screen.getByTestId("status-spinner");
    expect(flat(spinner)).toMatchObject({ width: 56, height: 56, borderRadius: 9999, backgroundColor: "#FAF9F7" });
    expect(spinner.props.accessibilityRole).toBe("progressbar");
  });

  it("holds extra content under the text, the actions 24pt above the home indicator, and the menu at the top right", () => {
    renderOnPhone(
      <AuthStatusScreen
        testID="status"
        icon={ComputerIcon}
        title="Set up your free computer"
        body="x"
        menu={<Text>menu</Text>}
        actions={<Text>actions</Text>}
      >
        <Text>checklist</Text>
      </AuthStatusScreen>,
    );

    expect(within(screen.getByTestId("status-content")).getByText("checklist")).toBeTruthy();
    expect(within(screen.getByTestId("status-actions")).getByText("actions")).toBeTruthy();
    expect(flat(screen.getByTestId("status-actions"))).toMatchObject({ paddingBottom: 58, paddingHorizontal: 20, gap: 12 });
    expect(flat(screen.getByTestId("status-menu"))).toMatchObject({ position: "absolute", top: 58, right: 12 });
    expect(within(screen.getByTestId("status-menu")).getByText("menu")).toBeTruthy();
  });
});

describe("AuthField", () => {
  afterEach(cleanup);

  it("labels an outlined field and shows its hint below", () => {
    render(
      <AuthField
        testID="username"
        label="Username"
        hint="4–31 characters: lowercase letters, numbers and hyphens. Starts with a letter."
        value="alex-lee"
        onChangeText={jest.fn()}
      />,
    );

    expect(flat(screen.getByText("Username"))).toMatchObject({ fontFamily: "Geist_500Medium", fontSize: 13, lineHeight: 18, color: "#635F5F" });
    expect(flat(screen.getByTestId("username-field"))).toMatchObject({ gap: 6 });
    expect(screen.UNSAFE_getByType(TextField).props).toMatchObject({ appearance: "outlined", invalid: false, accessibilityLabel: "Username" });
    expect(flat(screen.getByText(/4–31 characters/))).toMatchObject({ fontSize: 13, color: "#635F5F" });
  });

  it("replaces the hint with the error, in the danger colour, and marks the field invalid", () => {
    render(
      <AuthField
        testID="username"
        label="Username"
        hint="4–31 characters"
        error="That username is taken. Try another."
        value="alex"
        onChangeText={jest.fn()}
      />,
    );

    expect(screen.queryByText("4–31 characters")).toBeNull();
    const error = screen.getByText("That username is taken. Try another.");
    expect(flat(error)).toMatchObject({ fontSize: 13, lineHeight: 18, color: "#BA5236" });
    expect(error.props.accessibilityLiveRegion).toBe("polite");
    expect(screen.UNSAFE_getByType(TextField).props.invalid).toBe(true);
  });

  it("can carry an action at the end of its error", () => {
    const onPress = jest.fn();
    render(
      <AuthField
        label="Email"
        error="This email already has an account."
        errorAction={{ label: "Sign in instead", onPress }}
        value="alex@example.com"
        onChangeText={jest.fn()}
      />,
    );

    const action = screen.getByRole("link", { name: "Sign in instead" });
    fireEvent.press(action);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("AuthTextLink", () => {
  afterEach(cleanup);

  it("sets the lead in secondary text and the link in medium text, and opens it on press", () => {
    const onPress = jest.fn();
    render(<AuthTextLink lead="New here?" link="Create account" onPress={onPress} />);

    const link = screen.getByRole("link", { name: "Create account" });
    expect(flat(screen.getByText("New here?"))).toMatchObject({ fontFamily: "Geist_400Regular", fontSize: 14, color: "#635F5F" });
    expect(flat(screen.getByText("Create account"))).toMatchObject({ fontFamily: "Geist_500Medium", fontSize: 14, color: "#242323" });
    fireEvent.press(link);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("comes in the 13pt size, and gives the link a 44pt tall target", () => {
    render(<AuthTextLink size="small" lead="Self-hosted?" link="Connect your server" onPress={jest.fn()} />);

    expect(flat(screen.getByText("Connect your server"))).toMatchObject({ fontSize: 13, lineHeight: 18 });
    const link = screen.getByRole("link", { name: "Connect your server" });
    expect(18 + (link.props.hitSlop.top as number) + (link.props.hitSlop.bottom as number)).toBeGreaterThanOrEqual(44);
  });
});

describe("AuthLegalNotice", () => {
  afterEach(cleanup);

  it("names the Terms and Privacy Policy as links that open the published pages", () => {
    const openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    render(<AuthLegalNotice lead="By continuing, you agree to the" terms="Terms" />);

    expect(screen.getByText("By continuing, you agree to the Terms and Privacy Policy.")).toBeTruthy();
    fireEvent.press(screen.getByRole("link", { name: "Terms" }));
    expect(openURL).toHaveBeenLastCalledWith("https://matrix-os.com/terms");
    fireEvent.press(screen.getByRole("link", { name: "Privacy Policy" }));
    expect(openURL).toHaveBeenLastCalledWith("https://matrix-os.com/privacy");
    expect(flat(screen.getByText("Terms"))).toMatchObject({ fontSize: 13, color: "#635F5F", textDecorationLine: "underline" });
    openURL.mockRestore();
  });
});
