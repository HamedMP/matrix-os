import { act, cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";

import { KeyAccessoryBar, applyArmedCtrl } from "../../components/session/KeyAccessoryBar";
import { buildTerminalControlSequence } from "../../lib/terminal-state";

jest.mock("expo-clipboard", () => ({ getStringAsync: jest.fn(async () => "git status") }));

function Harness({ onSend }: { onSend: (data: string) => void }) {
  const [armed, setArmed] = useState(false);
  return <KeyAccessoryBar onSend={onSend} ctrlArmed={armed} onCtrlArmedChange={setArmed} />;
}

describe("M/Key accessory bar (MB-V2)", () => {
  afterEach(cleanup);

  it("page 1 and page 2 hold the keys from 3211:470 in order", () => {
    render(<Harness onSend={jest.fn()} />);
    const labels = () => screen.getAllByRole("button").map((b) => b.props.accessibilityLabel);
    expect(labels()).toEqual(["Stop (control C)", "Escape", "Tab", "Control", "Up arrow", "Down arrow", "More keys"]);
    fireEvent.press(screen.getByTestId("key-page"));
    expect(labels()).toEqual(["Home", "End", "Shift tab", "Paste", "Left arrow", "Right arrow", "More keys"]);
    expect(screen.getByText("2/2")).toBeTruthy();
  });

  it("each key sends the bytes buildTerminalControlSequence makes", () => {
    const onSend = jest.fn();
    render(<Harness onSend={onSend} />);
    fireEvent.press(screen.getByTestId("key-stop"));
    fireEvent.press(screen.getByTestId("key-escape"));
    fireEvent.press(screen.getByTestId("key-up"));
    expect(onSend.mock.calls.map(([d]) => d)).toEqual([
      buildTerminalControlSequence("ctrl-c"), buildTerminalControlSequence("escape"), buildTerminalControlSequence("arrow-up"),
    ]);
  });

  it("ctrl arms for one key and then releases", () => {
    render(<Harness onSend={jest.fn()} />);
    fireEvent.press(screen.getByTestId("key-ctrl"));
    expect(screen.getByTestId("key-ctrl").props.accessibilityState).toMatchObject({ selected: true });
    fireEvent.press(screen.getByTestId("key-tab"));
    expect(screen.getByTestId("key-ctrl").props.accessibilityState).toMatchObject({ selected: false });
    expect(applyArmedCtrl("c", true)).toEqual({ data: "\x03", used: true });
    expect(applyArmedCtrl("c", false)).toEqual({ data: "c", used: false });
  });

  it("holding an arrow repeats until release", () => {
    jest.useFakeTimers();
    try {
      const onSend = jest.fn();
      render(<Harness onSend={onSend} />);
      fireEvent(screen.getByTestId("key-down"), "pressIn");
      act(() => { jest.advanceTimersByTime(350 + 60 * 3); });
      fireEvent(screen.getByTestId("key-down"), "pressOut");
      const sent = onSend.mock.calls.length;
      expect(sent).toBeGreaterThanOrEqual(3);
      act(() => { jest.advanceTimersByTime(1_000); });
      expect(onSend.mock.calls.length).toBe(sent);
    } finally {
      jest.useRealTimers();
    }
  });

  it("Paste sends the clipboard", async () => {
    const onSend = jest.fn();
    render(<Harness onSend={onSend} />);
    fireEvent.press(screen.getByTestId("key-page"));
    await act(async () => { fireEvent.press(screen.getByTestId("key-paste")); });
    expect(onSend).toHaveBeenCalledWith("git status");
  });
});
