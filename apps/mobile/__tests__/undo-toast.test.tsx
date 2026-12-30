import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

import { ToastHost } from "../components/ui/Toast";
import { showToast } from "../lib/toast";
import { showUndoToast } from "../lib/undo-toast";

const undoButton = () => screen.queryByRole("button", { name: "Undo" });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it.each([
  ["for a moment", false, 5_000, 7_000],
  ["longer for someone who listens to the screen", true, 25_000, 31_000],
])("offers Undo %s", async (_case, listening, still, gone) => {
  jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockResolvedValue(listening);
  render(<ToastHost wakeSource={null} />);
  await act(() => showUndoToast(showToast, "Moved to Trash", jest.fn()));

  await wait(still);
  expect(undoButton()).toBeTruthy();
  await wait(gone - still);
  expect(undoButton()).toBeNull();
});

it("takes the change back when Undo is pressed", async () => {
  const undo = jest.fn();
  render(<ToastHost wakeSource={null} />);
  await act(() => showUndoToast(showToast, "Moved to Trash", undo));

  fireEvent.press(undoButton()!);
  expect(undo).toHaveBeenCalledTimes(1);
});
