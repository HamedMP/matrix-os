import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import { Modal, Platform, ScrollView, TextInput, type TextInputInstance } from "react-native";

import { ConfirmDialog, type ConfirmDialogProps } from "../components/ui/ConfirmDialog";

function renderDialog(props: Partial<ConfirmDialogProps> = {}) {
  const onCancel = jest.fn();
  const onConfirm = jest.fn();
  const view = render(
    <ConfirmDialog
      visible
      title="Delete connection?"
      message="This revokes Matrix access to amin@example.com in GitHub."
      confirmLabel="Delete"
      confirmAccessibilityLabel="Confirm delete connection"
      dismissAccessibilityLabel="Close delete connection popup"
      onCancel={onCancel}
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { ...view, onCancel, onConfirm };
}

describe("ConfirmDialog", () => {
  beforeEach(() => {
    jest.mocked(Haptics.notificationAsync).mockClear();
  });

  it("asks with a title, the consequence, Cancel and the action, over the screen", () => {
    renderDialog();

    expect(screen.UNSAFE_getByType(Modal).props).toMatchObject({ visible: true, transparent: true, animationType: "fade" });
    expect(screen.getByText("Delete connection?")).toBeTruthy();
    expect(screen.getByText("This revokes Matrix access to amin@example.com in GitHub.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm delete connection" })).toBeTruthy();
  });

  it("confirms with the action, and cancels with Cancel, the backdrop or the system back", () => {
    const { onCancel, onConfirm } = renderDialog();

    fireEvent.press(screen.getByRole("button", { name: "Confirm delete connection" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.press(screen.getByLabelText("Close delete connection popup"));
    screen.UNSAFE_getByType(Modal).props.onRequestClose();
    expect(onCancel).toHaveBeenCalledTimes(3);
  });

  it("plays the warning haptic as a destructive dialog opens, and not for one that is not", () => {
    const view = renderDialog({ destructive: true, visible: false });
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();

    view.rerender(
      <ConfirmDialog
        visible
        destructive
        title="Delete terminal session?"
        message="This can't be undone."
        confirmLabel="Delete"
        dismissAccessibilityLabel="Close terminal popup"
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      />,
    );
    expect(Haptics.notificationAsync).toHaveBeenCalledWith(Haptics.NotificationFeedbackType.Warning);
    view.unmount();

    jest.mocked(Haptics.notificationAsync).mockClear();
    renderDialog({ destructive: false });
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
  });

  it("waits while the action runs: both buttons are off and the backdrop does nothing", () => {
    const { onCancel, onConfirm } = renderDialog({ busy: true });

    for (const name of ["Cancel", "Confirm delete connection"]) {
      const button = screen.getByRole("button", { name });
      expect(button.props.accessibilityState).toMatchObject({ disabled: true });
      fireEvent.press(button);
    }
    fireEvent.press(screen.getByLabelText("Close delete connection popup"));
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("shows what went wrong under the message", () => {
    renderDialog({ error: "Could not delete connection. Try again." });

    expect(screen.getByText("Could not delete connection. Try again.").props.accessibilityRole).toBe("alert");
  });

  it("can hold a text field, such as a new name, that confirms from the keyboard too", () => {
    const onChangeText = jest.fn();
    const { onConfirm } = renderDialog({
      field: { accessibilityLabel: "Terminal session name", value: "build", onChangeText, maxLength: 64 },
    });

    const field = screen.getByLabelText("Terminal session name");
    expect(field.props).toMatchObject({ value: "build", maxLength: 64, autoFocus: true, returnKeyType: "done" });
    fireEvent.changeText(field, "build-2");
    expect(onChangeText).toHaveBeenCalledWith("build-2");
    fireEvent(field, "submitEditing");
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("selects all of the field's text as it opens, or only the part it is told to", () => {
    const field = { accessibilityLabel: "New name", value: "plan.md", onChangeText: jest.fn() };
    const view = renderDialog({ field });
    expect(screen.getByLabelText("New name").props.selectTextOnFocus).toBe(true);
    view.unmount();

    renderDialog({ field: { ...field, selectTo: 4 } });
    const input = screen.UNSAFE_getByType(TextInput);
    // Jest's text field has no selection of its own.
    const setSelection = jest.fn();
    Object.assign(input.instance as object, { setSelection });
    expect(input.props.selectTextOnFocus).toBe(false);
    fireEvent(screen.getByLabelText("New name"), "focus");
    expect(setSelection).toHaveBeenCalledWith(0, 4);
  });

  it("corrects and spell-checks a name in ordinary words, and leaves any other, such as a file's, as typed", () => {
    const field = { accessibilityLabel: "New name", value: "plan.md", onChangeText: jest.fn() };
    const view = renderDialog({ field });
    expect(screen.getByLabelText("New name").props).toMatchObject({ autoCapitalize: "none", autoCorrect: false, spellCheck: false });
    view.unmount();

    renderDialog({ field: { ...field, prose: true } });
    expect(screen.getByLabelText("New name").props).toMatchObject({ autoCapitalize: "sentences", autoCorrect: true, spellCheck: true });
  });

  it("keeps the field and its error in view when large text makes the dialog taller than the screen", () => {
    renderDialog({ field: { accessibilityLabel: "New name", value: "plan.md", onChangeText: jest.fn() }, error: "This name is taken." });
    const content = screen.UNSAFE_getByType(ScrollView);
    const scrollToEnd = jest.fn();
    Object.assign(content.instance as object, { scrollToEnd });

    fireEvent(content, "contentSizeChange", 320, 900);
    expect(scrollToEnd).toHaveBeenCalledTimes(1);
    // The keyboard took part of the screen.
    fireEvent(content, "layout", { nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 200 } } });
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
    expect(within(content).queryByText("Cancel")).toBeNull();
  });

  it("opens Android's keyboard once the dialog's own window takes input, not before", () => {
    jest.useFakeTimers();
    const os = jest.replaceProperty(Platform, "OS", "android");
    try {
      renderDialog({ field: { accessibilityLabel: "Chat name", value: "Ideas", onChangeText: jest.fn() } });
      const input = screen.UNSAFE_getByType(TextInput);
      const focus = jest.spyOn(input.instance as unknown as TextInputInstance, "focus");
      expect(input.props.autoFocus).toBe(false);

      act(() => { screen.UNSAFE_getByType(Modal).props.onShow(); });
      expect(focus).not.toHaveBeenCalled();
      act(() => { jest.advanceTimersByTime(100); });
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      os.restore();
      jest.useRealTimers();
    }
  });
});
