import { cleanup, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Text } from "react-native";

import { Composer, type ComposerProps } from "../components/chat/Composer";
import { Icon } from "../components/ui/Icon";
import { MicIcon, SendIcon, StopIcon } from "../components/ui/icons";
import type { ComposerAttachment } from "../lib/chat-attachments";
import type { ComposerSpeech } from "../lib/speech/composer-speech";

import { flat } from "./ui-test-utils";

function renderComposer(overrides: Partial<ComposerProps> = {}) {
  const props: ComposerProps = {
    draft: "",
    onChangeDraft: jest.fn(),
    placeholder: "Ask anything",
    canSend: false,
    onSend: jest.fn(),
    keyboardOpen: false,
    ...overrides,
  };
  render(<Composer {...props} />);
  return props;
}

function iconOf(label: string) {
  return screen.getByRole("button", { name: label }).findByType(Icon).props;
}

const mapPhoto: ComposerAttachment = {
  id: `att_${"b".repeat(32)}`, uri: "file:///map.png", name: "map.png", mimeType: "image/png", kind: "image", sizeBytes: 3,
};

describe("Composer", () => {
  afterEach(cleanup);

  it("shows a send error alongside an attachment warning", () => {
    renderComposer({
      attachmentNotice: "The selected model cannot read photos.",
      sendError: "Could not confirm delivery. Retry to check again.",
    });

    expect(screen.getAllByRole("alert").map((alert) => alert.props.children)).toEqual([
      "The selected model cannot read photos.",
      "Could not confirm delivery. Retry to check again.",
    ]);
  });

  it("is a bordered card 12pt from the sides and 10pt above the tab bar", () => {
    renderComposer();

    expect(flat(screen.getByTestId("composer"))).toMatchObject({ paddingHorizontal: 12, paddingBottom: 10 });
    expect(flat(screen.getByTestId("composer-card"))).toMatchObject({
      backgroundColor: "#FFFEFC",
      borderWidth: 1,
      borderColor: "#F3F2F2",
      borderRadius: 22,
      boxShadow: "0 4px 16px rgba(0, 0, 0, 0.06)",
    });
  });

  it("sits 8pt above the keyboard while the keyboard is open", () => {
    renderComposer({ keyboardOpen: true });

    expect(flat(screen.getByTestId("composer")).paddingBottom).toBe(8);
  });

  it("pads the input 14pt at the top and sides and leaves 10pt above and below the toolbar", () => {
    renderComposer();

    expect(flat(screen.getByLabelText("Message Matrix"))).toMatchObject({
      paddingTop: 14,
      paddingHorizontal: 14,
      paddingBottom: 10,
      // One 22pt line of text between the two paddings, which also makes the
      // empty input a 46pt target.
      minHeight: 14 + 22 + 10,
    });
    expect(flat(screen.getByTestId("composer-toolbar"))).toMatchObject({
      flexDirection: "row",
      alignItems: "center",
      paddingHorizontal: 14,
      paddingBottom: 10,
    });
    expect(flat(screen.getByTestId("composer-toolbar-leading"))).toMatchObject({ flexDirection: "row", gap: 8 });
  });

  it("writes the draft in the 16pt body style with a tertiary placeholder and a success caret", () => {
    renderComposer({ draft: "Add a weekly view too" });

    const input = screen.getByLabelText("Message Matrix");
    expect(input.props.value).toBe("Add a weekly view too");
    expect(flat(input)).toMatchObject({ fontFamily: "Geist_400Regular", fontSize: 16, color: "#242323" });
    expect(input.props.placeholderTextColor).toBe("#8A8686");
    expect(input.props.selectionColor).toBe("#288A5B");
    expect(input.props.cursorColor).toBe("#288A5B");
  });

  it.each(["Ask anything", "Reply…", "Signing in…"])("shows the placeholder it is given: %s", (placeholder) => {
    renderComposer({ placeholder });

    expect(screen.getByPlaceholderText(placeholder)).toBeTruthy();
  });

  it("takes several lines, where the return key starts a new line and only the button sends", () => {
    const { onSend, onChangeDraft } = renderComposer({ draft: "Ship it", canSend: true });

    const input = screen.getByLabelText("Message Matrix");
    expect(input.props.multiline).toBe(true);
    // The keyboard shows its ordinary return key, which adds a line break.
    expect(input.props.returnKeyType).toBeUndefined();
    expect(input.props.submitBehavior).toBeUndefined();
    expect(input.props.onSubmitEditing).toBeUndefined();
    fireEvent.changeText(input, "Ship it\nand tag the release");
    expect(onChangeDraft).toHaveBeenCalledWith("Ship it\nand tag the release");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("grows with the draft up to six 22pt lines, then scrolls inside", () => {
    renderComposer({ draft: "One\nTwo\nThree\nFour\nFive\nSix\nSeven" });

    const input = screen.getByLabelText("Message Matrix");
    expect(flat(input)).toMatchObject({
      lineHeight: 22,
      // The first line sits at the top, as the following ones do, on Android too.
      textAlignVertical: "top",
      maxHeight: 14 + 6 * 22 + 10,
    });
    expect(input.props.scrollEnabled).not.toBe(false);
  });

  describe("text put in from outside the keyboard", () => {
    // React Native sizes the input from the text of its previous layout, so
    // the input is laid out once more when its text came from the app.
    function minHeightAfter(change: (input: ReturnType<typeof screen.getByLabelText>) => void, draft: string) {
      const props: ComposerProps = {
        draft: "",
        onChangeDraft: jest.fn(),
        placeholder: "Ask anything",
        canSend: false,
        onSend: jest.fn(),
        keyboardOpen: false,
      };
      render(<Composer {...props} />);
      const input = () => screen.getByLabelText("Message Matrix");
      const before = Number(flat(input()).minHeight);
      change(input());
      screen.rerender(<Composer {...props} draft={draft} />);
      return { before, after: Number(flat(input()).minHeight) };
    }

    it("lays the input out again when the app puts text in it, too slightly to see", () => {
      const { before, after } = minHeightAfter(() => undefined, "A dictated message long enough to need a second line in the input");

      expect(after).not.toBe(before);
      expect(Math.abs(after - before)).toBeLessThan(0.1);
    });

    it("does not when the person types the text", () => {
      const { before, after } = minHeightAfter((input) => fireEvent.changeText(input, "Typed"), "Typed");

      expect(after).toBe(before);
    });
  });

  it("cannot be typed in while it is not editable", () => {
    renderComposer({ placeholder: "Signing in…", editable: false });

    expect(screen.getByLabelText("Message Matrix").props.editable).toBe(false);
  });

  it("reports focus and blur", () => {
    const onFocus = jest.fn();
    const onBlur = jest.fn();
    renderComposer({ onFocus, onBlur });

    fireEvent(screen.getByLabelText("Message Matrix"), "focus");
    fireEvent(screen.getByLabelText("Message Matrix"), "blur");

    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("puts the control that adds to the message first in the toolbar, and the model control after it", () => {
    renderComposer({ addControl: <Text>add</Text>, modelControl: <Text>Matrix AI · Sonnet 5</Text> });

    const leading = screen.getByTestId("composer-toolbar-leading");
    expect(within(leading).getAllByText(/./).map((text) => text.props.children)).toEqual(["add", "Matrix AI · Sonnet 5"]);
  });

  it("has no button that does nothing where a screen gives it no control to add with", () => {
    renderComposer();

    expect(within(screen.getByTestId("composer-toolbar-leading")).queryAllByRole("button")).toEqual([]);
  });

  describe("attachments", () => {
    const photo: ComposerAttachment = {
      id: "att_f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0", uri: "file:///cache/flowers.jpg", name: "flowers.jpg", mimeType: "image/jpeg", kind: "image", sizeBytes: 2_048,
    };
    const notes: ComposerAttachment = {
      id: "att_0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e", uri: "file:///tmp/notes.txt", name: "notes.txt", mimeType: "text/plain", kind: "file", sizeBytes: 92,
    };

    it("shows none of their row while nothing is waiting", () => {
      renderComposer({ attachments: [], onRemoveAttachment: jest.fn() });

      expect(screen.queryByTestId("composer-attachments")).toBeNull();
    });

    it("shows what is waiting in a row inside the card, above the input: photos as pictures, files by name", () => {
      renderComposer({ attachments: [photo, notes], onRemoveAttachment: jest.fn() });

      const card = screen.getByTestId("composer-card");
      const row = within(card).getByTestId("composer-attachments");
      expect(row.props.horizontal).toBe(true);
      expect(within(row).getAllByTestId("composer-attachment")).toHaveLength(2);
      expect(within(row).getByLabelText("flowers.jpg").props.source).toEqual({ uri: "file:///cache/flowers.jpg" });
      expect(within(row).getByText("notes.txt")).toBeTruthy();
      // The row comes before the input in the card.
      const order = within(card).getAllByLabelText(/^(flowers\.jpg|Message Matrix)$/).map((node) => node.props.accessibilityLabel);
      expect(order).toEqual(["flowers.jpg", "Message Matrix"]);
    });

    it("says under them why the message cannot be sent, when it is told so", () => {
      renderComposer({
        attachments: [photo],
        onRemoveAttachment: jest.fn(),
        attachmentNotice: "The selected model cannot read photos. Remove it or choose another model.",
      });

      const notice = screen.getByRole("alert");
      expect(notice.props.children).toBe("The selected model cannot read photos. Remove it or choose another model.");
      expect(flat(notice)).toMatchObject({ fontSize: 12, paddingHorizontal: 14 });
      // Inside the card, after the attachments and before the input.
      const card = screen.getByTestId("composer-card");
      expect(within(card).getByTestId("composer-attachment-notice")).toBeTruthy();
    });

    it("says nothing under them otherwise", () => {
      renderComposer({ attachments: [photo], onRemoveAttachment: jest.fn(), attachmentNotice: null });

      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("removes the one whose remove button is pressed", () => {
      const onRemoveAttachment = jest.fn();
      renderComposer({ attachments: [photo, notes], onRemoveAttachment });

      fireEvent.press(screen.getByRole("button", { name: "Remove notes.txt" }));

      expect(onRemoveAttachment).toHaveBeenCalledTimes(1);
      expect(onRemoveAttachment).toHaveBeenCalledWith("att_0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e0e");
    });

    it("answers a tap on a remove button over at least 44pt", () => {
      renderComposer({ attachments: [photo], onRemoveAttachment: jest.fn() });

      const remove = screen.getByRole("button", { name: "Remove flowers.jpg" });
      const { width, height } = flat(remove);
      expect(Number(width) + 2 * remove.props.hitSlop).toBeGreaterThanOrEqual(44);
      expect(Number(height) + 2 * remove.props.hitSlop).toBeGreaterThanOrEqual(44);
    });
  });

  it("has a round 44pt send button in the text colour that sends when it can", () => {
    const { onSend } = renderComposer({ draft: "Ship it", canSend: true });

    const send = screen.getByRole("button", { name: "Send message" });
    expect(flat(send)).toMatchObject({ width: 44, height: 44, borderRadius: 9999, backgroundColor: "#242323" });
    expect(iconOf("Send message")).toMatchObject({ icon: SendIcon, size: 18, color: "#FFFEFC" });
    expect(send.props.accessibilityState).toMatchObject({ disabled: false });

    fireEvent.press(send);

    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("looks the same when it cannot send, but is disabled", () => {
    const { onSend } = renderComposer({ canSend: false });

    const send = screen.getByRole("button", { name: "Send message" });
    expect(flat(send)).toMatchObject({ backgroundColor: "#242323" });
    expect(flat(send).opacity).toBeUndefined();
    expect(send.props.accessibilityState).toMatchObject({ disabled: true });

    fireEvent.press(send);

    expect(onSend).not.toHaveBeenCalled();
  });

  it("turns send into a stop button while a turn is running", () => {
    const onStop = jest.fn();
    const { onSend } = renderComposer({ running: true, onStop, canSend: false });

    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    const stop = screen.getByRole("button", { name: "Stop" });
    expect(flat(stop)).toMatchObject({ width: 44, height: 44, borderRadius: 9999, backgroundColor: "#242323" });
    expect(iconOf("Stop")).toMatchObject({ icon: StopIcon, size: 16, color: "#FFFEFC" });

    fireEvent.press(stop);

    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps the stop button disabled until there is a run to stop", () => {
    renderComposer({ running: true, canSend: false });

    expect(screen.getByRole("button", { name: "Stop" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  describe("sending while a turn runs", () => {
    const button = (name: string) => screen.queryByRole("button", { name });

    it("keeps Send beside Stop, with a tap on each doing its own thing", () => {
      const onStop = jest.fn();
      const { onSend } = renderComposer({ running: true, onStop, draft: "And a hotel", canSend: true, duringRun: { canSteer: false } });

      fireEvent.press(button("Send message")!);
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(onStop).not.toHaveBeenCalled();
      fireEvent.press(button("Stop")!);
      expect(onStop).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Sends when the agent finishes")).toBeTruthy();
    });

    it("says nothing about sending until there is something to send", () => {
      renderComposer({ running: true, onStop: jest.fn(), duringRun: { onSteer: jest.fn(), canSteer: false } });

      expect(button("Send message")!.props.accessibilityState).toMatchObject({ disabled: true });
      expect(button("Stop")).toBeTruthy();
      expect(screen.queryByText("Sends when the agent finishes")).toBeNull();
      expect(button("Steer now")).toBeNull();
    });

    it("offers Steer now by name where the agent takes messages, and nowhere else", () => {
      const onSteer = jest.fn();
      const { onSend } = renderComposer({ running: true, draft: "Only trains", canSend: true, duringRun: { onSteer, canSteer: true } });
      fireEvent.press(button("Steer now")!);
      expect(onSteer).toHaveBeenCalledTimes(1);
      expect(onSend).not.toHaveBeenCalled();

      cleanup();
      renderComposer({ running: true, draft: "Only trains", canSend: true, duringRun: { canSteer: false } });
      expect(button("Steer now")).toBeNull();
    });

    it.each(["queue", "steer"] as const)("holds both ways of sending while one is on its way: %s", (sending) => {
      renderComposer({ running: true, draft: "Only trains", canSend: false, sending, duringRun: { onSteer: jest.fn(), canSteer: false } });

      const busy = ["Send message", "Steer now"].filter((name) => button(name)!.props.accessibilityState.busy);
      expect(busy).toEqual([sending === "queue" ? "Send message" : "Steer now"]);
      for (const name of ["Send message", "Steer now"]) {
        expect(button(name)!.props.accessibilityState).toMatchObject({ disabled: true });
      }
    });
  });

  describe("editing a queued message", () => {
    const editing = { id: "qturn_one", hasAttachments: false, canSave: true, saving: false, onSave: jest.fn(), onCancel: jest.fn() };

    it("saves or cancels in place of sending, and hides what belongs to the draft", () => {
      const onStop = jest.fn();
      const { onSend } = renderComposer({
        draft: "Find a hostel", editing, running: true, onStop, canSend: true, duringRun: { onSteer: jest.fn(), canSteer: true },
        addControl: <Text>Add</Text>, modelControl: <Text>Model</Text>, attachments: [mapPhoto], onRemoveAttachment: jest.fn(),
        attachmentNotice: "The selected model cannot read photos.",
      });

      expect(screen.getByText("Editing a queued message")).toBeTruthy();
      expect(screen.getByLabelText("Queued message").props.value).toBe("Find a hostel");
      for (const hidden of ["Add", "Model", "The selected model cannot read photos.", "Sends when the agent finishes"]) {
        expect(screen.queryByText(hidden)).toBeNull();
      }
      expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
      expect(screen.queryByLabelText(/map\.png/)).toBeNull();
      fireEvent.press(screen.getByRole("button", { name: "Save" }));
      fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
      expect(editing.onSave).toHaveBeenCalledTimes(1);
      expect(editing.onCancel).toHaveBeenCalledTimes(1);
      expect(onSend).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    });

    // Android leaves the keyboard open without a field behind it, and what is typed is lost.
    it.each([true, false])("gives the cursor back to the draft when the keyboard is open (%s)", (keyboardOpen) => {
      const props = renderComposer({ keyboardOpen });
      expect(screen.getByLabelText("Message Matrix").props.autoFocus).toBe(false);

      screen.rerender(<Composer {...props} editing={editing} />);
      screen.rerender(<Composer {...props} />);

      expect(screen.getByLabelText("Message Matrix").props.autoFocus).toBe(keyboardOpen);
    });

    it("says that attachments stay, and holds both buttons while saving", () => {
      renderComposer({ draft: "Find a hostel", editing: { ...editing, hasAttachments: true, canSave: false, saving: true } });

      expect(screen.getByText("Editing a queued message. Its attachments stay.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Save" }).props.accessibilityState).toMatchObject({ disabled: true, busy: true });
      expect(screen.getByRole("button", { name: "Cancel" }).props.accessibilityState).toMatchObject({ disabled: true });
    });
  });

  describe("dictation", () => {
    function speechOf(overrides: Partial<ComposerSpeech> = {}): ComposerSpeech {
      return {
        phase: "idle",
        control: { active: false, disabled: false, label: "Start voice input", visible: true },
        previewQuotaLabel: null,
        elapsedMs: 0,
        inputLevel: 0,
        inputLevelSequence: 0,
        error: null,
        start: jest.fn(),
        stop: jest.fn(),
        cancel: jest.fn(),
        retryCapabilities: jest.fn(),
        ...overrides,
      };
    }

    function trailingLabels() {
      return within(screen.getByTestId("composer-toolbar-trailing"))
        .getAllByRole("button")
        .map((button) => button.props.accessibilityLabel);
    }

    it("holds sending during a run until dictation has finished", () => {
      renderComposer({
        running: true, draft: "Only trains", canSend: true, duringRun: { onSteer: jest.fn(), canSteer: true },
        speech: speechOf({ phase: "transcribing" }),
      });

      for (const name of ["Send message", "Steer now"]) {
        expect(screen.getByRole("button", { name }).props.accessibilityState).toMatchObject({ disabled: true });
      }
    });

    it("has no microphone where a screen gives it no dictation", () => {
      renderComposer({ draft: "Ship it", canSend: true });

      expect(screen.UNSAFE_queryAllByType(Icon).some((icon) => icon.props.icon === MicIcon)).toBe(false);
      expect(screen.queryByLabelText(/voice|microphone|dictat|recording/i)).toBeNull();
    });

    it("puts a round 44pt microphone in the card colour just before send, which starts dictation", () => {
      const speech = speechOf();
      renderComposer({ speech });

      expect(trailingLabels()).toEqual(["Start voice input", "Send message"]);
      const mic = screen.getByRole("button", { name: "Start voice input" });
      expect(flat(mic)).toMatchObject({ width: 44, height: 44, borderRadius: 9999, backgroundColor: "#FAF9F7" });
      expect(iconOf("Start voice input")).toMatchObject({ icon: MicIcon, size: 18, color: "#242323" });

      fireEvent.press(mic);

      expect(speech.start).toHaveBeenCalledTimes(1);
    });

    it("cannot be started while the composer cannot be used", () => {
      const speech = speechOf();
      renderComposer({ speech, editable: false });

      fireEvent.press(screen.getByRole("button", { name: "Start voice input" }));

      expect(speech.start).not.toHaveBeenCalled();
    });

    it("waits on a spinner, and holds the message, while the microphone is being allowed", () => {
      const { onSend } = renderComposer({ draft: "Hi", canSend: true, speech: speechOf({ phase: "requesting_permission" }) });

      const waiting = screen.getByRole("button", { name: "Waiting for microphone permission" });
      expect(waiting.props.accessibilityState).toMatchObject({ busy: true, disabled: true });
      fireEvent.press(screen.getByRole("button", { name: "Send message" }));
      expect(onSend).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Message Matrix").props.placeholder).toBe("Waiting for microphone permission...");
    });

    it("shows the recording in the toolbar, with a way to drop it and one to finish it", () => {
      const speech = speechOf({ phase: "recording", elapsedMs: 67_400, inputLevel: 0.6, inputLevelSequence: 3 });
      renderComposer({ speech, addControl: <Text>add</Text>, modelControl: <Text>model</Text> });

      const leading = screen.getByTestId("composer-toolbar-leading");
      // The add and model controls make way for the recording.
      expect(within(leading).queryByText("add")).toBeNull();
      expect(within(leading).queryByText("model")).toBeNull();
      expect(within(leading).getAllByTestId("speech-waveform-bar")).toHaveLength(9);
      expect(within(leading).getByText("1:07")).toBeTruthy();
      expect(trailingLabels()).toEqual(["Cancel recording", "Stop recording"]);
      expect(screen.getByLabelText("Message Matrix").props.placeholder).toBe("Recording — stop when you're done");

      fireEvent.press(screen.getByRole("button", { name: "Stop recording" }));
      expect(speech.stop).toHaveBeenCalledTimes(1);
      fireEvent.press(screen.getByRole("button", { name: "Cancel recording" }));
      expect(speech.cancel).toHaveBeenCalledTimes(1);
    });

    it("finishes the recording from the button where send was, drawn as stop", () => {
      renderComposer({ speech: speechOf({ phase: "recording" }), running: true, onStop: jest.fn() });

      const finish = screen.getByRole("button", { name: "Stop recording" });
      expect(flat(finish)).toMatchObject({ width: 44, height: 44, borderRadius: 9999, backgroundColor: "#242323" });
      expect(iconOf("Stop recording")).toMatchObject({ icon: StopIcon, color: "#FFFEFC" });
      // The run's own stop waits until the recording is done.
      expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    });

    it("draws the waveform taller as the voice gets louder", () => {
      renderComposer({ speech: speechOf({ phase: "recording", inputLevel: 0, inputLevelSequence: 1 }) });
      const quiet = flat(screen.getAllByTestId("speech-waveform-bar").at(-1)!).height;

      screen.rerender(
        <Composer
          draft=""
          onChangeDraft={jest.fn()}
          placeholder="Ask anything"
          canSend={false}
          onSend={jest.fn()}
          keyboardOpen={false}
          speech={speechOf({ phase: "recording", inputLevel: 1, inputLevelSequence: 2 })}
        />,
      );

      expect(flat(screen.getAllByTestId("speech-waveform-bar").at(-1)!).height).toBeGreaterThan(Number(quiet));
    });

    it("says it is transcribing, offers to cancel, and holds the message until the words are in", () => {
      const speech = speechOf({ phase: "transcribing" });
      const { onSend } = renderComposer({ draft: "Hi", canSend: true, speech });

      expect(within(screen.getByTestId("composer-toolbar-leading")).getByText("Transcribing…")).toBeTruthy();
      expect(trailingLabels()).toEqual(["Cancel transcription", "Send message"]);
      fireEvent.press(screen.getByRole("button", { name: "Send message" }));
      expect(onSend).not.toHaveBeenCalled();

      fireEvent.press(screen.getByRole("button", { name: "Cancel transcription" }));
      expect(speech.cancel).toHaveBeenCalledTimes(1);
    });

    it("says why dictation did not work, inside the card above the input, and can be tried again", () => {
      const speech = speechOf({ phase: "error", error: "Speech allowance is unavailable" });
      renderComposer({ speech });

      const alert = screen.getByRole("alert");
      expect(alert.props.children).toBe("Speech allowance is unavailable");
      expect(flat(alert)).toMatchObject({ fontSize: 12, paddingHorizontal: 14, color: "#BA5236" });
      expect(within(screen.getByTestId("composer-card")).getByTestId("composer-speech-error")).toBe(alert);

      fireEvent.press(screen.getByRole("button", { name: "Start voice input" }));
      expect(speech.start).toHaveBeenCalledTimes(1);
    });

    it("shows the Preview allowance and its expiry inside the composer", () => {
      renderComposer({ speech: speechOf({
        previewQuotaLabel: "Preview dictation: 24 of 25 requests remaining until Oct 24, 2026, 2:00 AM GMT+2.",
      }) });

      const quota = screen.getByTestId("composer-speech-quota");
      expect(quota.props.children).toContain("24 of 25 requests remaining");
      expect(quota.props.accessibilityLiveRegion).toBe("polite");
    });

    it("retries stale speech availability without starting a recording", () => {
      const speech = speechOf({
        phase: "unavailable",
        control: { active: false, disabled: false, label: "Retry speech availability", visible: true },
      });
      renderComposer({ speech });

      fireEvent.press(screen.getByRole("button", { name: "Retry speech availability" }));

      expect(speech.retryCapabilities).toHaveBeenCalledTimes(1);
      expect(speech.start).not.toHaveBeenCalled();
    });

    it("keeps an exhausted Preview allowance visible but disables dictation", () => {
      const speech = speechOf({
        phase: "unavailable",
        control: { active: false, disabled: true, label: "Preview dictation allowance exhausted", visible: true },
        previewQuotaLabel: "Preview dictation: 0 of 25 requests remaining until Oct 24, 2026, 2:00 AM GMT+2.",
      });
      renderComposer({ speech });

      const button = screen.getByRole("button", { name: "Preview dictation allowance exhausted" });
      expect(button.props.accessibilityState).toMatchObject({ disabled: true });
      fireEvent.press(button);
      expect(speech.start).not.toHaveBeenCalled();
      expect(speech.retryCapabilities).not.toHaveBeenCalled();
    });
  });
});
