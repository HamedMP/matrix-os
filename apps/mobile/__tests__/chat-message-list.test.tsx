import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { AccessibilityInfo, FlatList, ScrollView, StyleSheet as NativeStyleSheet, Share, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { contentShape, shapes } from "@expo/ui/swift-ui/modifiers";

import * as mockContextMenu from "./context-menu-test-utils";
import type { ComputerPhotoRequest } from "../components/chat/MessageAttachments";
import { MessageList } from "../components/chat/MessageList";
import { messageEntering, messageEnteringReduced } from "../components/chat/message-motion";
import { AnalyticsMask } from "../lib/analytics";
import type { TranscriptMessage } from "../lib/canonical-chat-transcript";

import { drawnTestIds } from "./chat-test-utils";
import { CONTEXT_MENU_TEST_IDS, menuAround, menuItem, menuItemLabels } from "./context-menu-test-utils";
import { flat, resetReduceMotion } from "./ui-test-utils";

// Jest resolves the iOS files, so each message sits in a native context menu.
jest.mock("@expo/ui/swift-ui", () => mockContextMenu.swiftUiContextMenuModule());

function message(overrides: Partial<TranscriptMessage> & Pick<TranscriptMessage, "id" | "role" | "text">): TranscriptMessage {
  return { toolCalls: [], activities: [], isRunning: false, createdAt: 0, ...overrides };
}

const question = message({ id: "msg_user", role: "user", text: "Build an app that tracks my habits" });
const reply = message({
  id: "msg_reply", role: "assistant", text: "Done. It has a daily checklist.", elapsedSeconds: 12,
  activities: [{ id: "step_1", kind: "tool", state: "completed", label: "Created the app" }],
});
const textLayout = { nativeEvent: { layout: { x: 0, y: 0, width: 350, height: 100 } } };

describe("MessageList", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    act(() => jest.runOnlyPendingTimers());
    cleanup();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("draws the messages from the bottom up, 20pt from the sides and 14pt apart", () => {
    render(<MessageList messages={[reply, question]} chatId="chat_1" />);

    const list = screen.UNSAFE_getByType(FlatList);
    expect(list.props.inverted).toBe(true);
    expect(list.props.data).toEqual([reply, question]);
    const content = NativeStyleSheet.flatten(list.props.contentContainerStyle) as Record<string, unknown>;
    expect(content).toMatchObject({ paddingHorizontal: 20, paddingVertical: 20, gap: 14 });
    // A short chat rests on the composer, as drawn, rather than under the top bar.
    expect(content.justifyContent).toBeUndefined();
  });

  it("anchors the transcript above a growing reply through its final update", () => {
    const working = { ...reply, text: "The opening line.", isRunning: true };
    const scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset").mockImplementation(() => {});
    const scrollToIndex = jest.spyOn(FlatList.prototype, "scrollToIndex").mockImplementation(() => {});
    const view = render(<MessageList messages={[question]} chatId="chat_1" />);
    const anchor = () => screen.UNSAFE_getByType(FlatList).props.maintainVisibleContentPosition;
    expect(anchor()).toBeUndefined();

    view.rerender(<MessageList messages={[{ ...working, text: "" }, question]} chatId="chat_1" />);
    expect(anchor()).toBeUndefined();

    view.rerender(<MessageList messages={[working, question]} chatId="chat_1" />);
    fireEvent(screen.getByTestId("assistant-text"), "layout", textLayout);
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 0, viewPosition: 1, animated: false });
    expect(anchor()).toEqual({ minIndexForVisible: 1 });

    view.rerender(<MessageList messages={[{ ...working, text: "The opening line. More detail." }, question]} chatId="chat_1" />);
    fireEvent(screen.getByTestId("assistant-text"), "layout", textLayout);
    expect(scrollToIndex).toHaveBeenCalledTimes(1);

    const final = { ...working, text: `${working.text}\n\n${"More detail. ".repeat(120)}`, isRunning: false };
    view.rerender(<MessageList messages={[final, question]} chatId="chat_1" />);
    expect(anchor()).toEqual({ minIndexForVisible: 1 });
    expect(scrollToOffset).not.toHaveBeenCalled();

    const nextQuestion = { ...question, id: "msg_next", delivery: "sending" as const };
    view.rerender(<MessageList messages={[nextQuestion, final, question]} chatId="chat_1" />);
    expect(anchor()).toBeUndefined();
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
  });

  it("uses the preceding prompt as the native anchor across reply sections and a footer", () => {
    const working = { ...reply, text: "The opening line.", isRunning: true };
    const later = { ...working, id: "msg_later", text: "More details." };
    const view = render(
      <MessageList messages={[working, question]} chatId="chat_1" footer={<Text>Needs your approval</Text>} />,
    );
    fireEvent(screen.getByTestId("assistant-text"), "layout", textLayout);
    view.rerender(
      <MessageList messages={[later, working, question]} chatId="chat_1" footer={<Text>Needs your approval</Text>} />,
    );

    expect(screen.UNSAFE_getByType(ScrollView).props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 3 });

    view.rerender(<MessageList messages={[reply, question]} chatId="chat_2" />);
    expect(screen.UNSAFE_getByType(ScrollView).props.maintainVisibleContentPosition).toBeUndefined();
  });

  it("keeps a reader's place when they start a drag before the reply has text", () => {
    const scrollToIndex = jest.spyOn(FlatList.prototype, "scrollToIndex").mockImplementation(() => {});
    const working = { ...reply, text: "", isRunning: true };
    const view = render(<MessageList messages={[working, question]} chatId="chat_1" />);
    fireEvent(screen.UNSAFE_getByType(ScrollView), "scrollBeginDrag", { nativeEvent: { contentOffset: { x: 0, y: 120 } } });

    view.rerender(<MessageList messages={[{ ...working, text: "The opening line." }, question]} chatId="chat_1" />);
    fireEvent(screen.getByTestId("assistant-text"), "layout", textLayout);
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(screen.UNSAFE_getByType(FlatList).props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 1 });
  });

  it("shows a message steered from this phone wherever the person was reading, and one from elsewhere without moving", () => {
    const scrollToOffset = jest.spyOn(FlatList.prototype, "scrollToOffset").mockImplementation(() => {});
    const earlier = [{ ...reply, isRunning: true }, question];
    const steered = message({ id: "msg_steered", role: "user", text: "Only trains", isRunning: true });
    const view = render(<MessageList messages={earlier} chatId="chat_1" />);
    fireEvent(screen.UNSAFE_getByType(ScrollView), "scrollBeginDrag", { nativeEvent: { contentOffset: { x: 0, y: 120 } } });
    view.rerender(<MessageList messages={[steered, ...earlier]} chatId="chat_1" />);
    expect(scrollToOffset).not.toHaveBeenCalled();

    view.rerender(<MessageList messages={[{ ...steered, steeredHere: true }, ...earlier]} chatId="chat_1" />);
    expect(scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    // The reply above it still grows, and must not push it out of view.
    expect(screen.UNSAFE_getByType(FlatList).props.maintainVisibleContentPosition).toBeUndefined();
  });

  it("positions the opening when a completed reply replaces a working placeholder", () => {
    const scrollToIndex = jest.spyOn(FlatList.prototype, "scrollToIndex").mockImplementation(() => {});
    const placeholder = { ...reply, id: "run-placeholder-1", text: "", isRunning: true };
    const view = render(<MessageList messages={[placeholder, question]} chatId="chat_1" />);
    expect(scrollToIndex).not.toHaveBeenCalled();

    view.rerender(<MessageList messages={[{ ...reply, text: "The complete opening. ".repeat(120) }, question]} chatId="chat_1" />);
    fireEvent(screen.getByTestId("assistant-text"), "layout", textLayout);

    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 0, viewPosition: 1, animated: false });
    expect(screen.UNSAFE_getByType(FlatList).props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 1 });
  });

  it.each([
    { text: "![Boat](~/data/images/boat.png)" },
    { text: "", attachments: [{ id: "image", label: "Boat", kind: "image" as const, path: "data/images/boat.png" }] },
  ])("anchors a completed image-only reply from its attachment layout", (imageReply) => {
    const scrollToIndex = jest.spyOn(FlatList.prototype, "scrollToIndex").mockImplementation(() => {});
    const placeholder = { ...reply, id: "run-placeholder-1", text: "", isRunning: true };
    const renderComputerPhoto = () => <View testID="reply-image" />;
    const view = render(<MessageList messages={[placeholder, question]} chatId="chat_1" renderComputerPhoto={renderComputerPhoto} />);
    expect(scrollToIndex).not.toHaveBeenCalled();

    view.rerender(<MessageList messages={[{ ...reply, ...imageReply }, question]} chatId="chat_1" renderComputerPhoto={renderComputerPhoto} />);
    expect(screen.queryByTestId("assistant-text")).toBeNull();
    fireEvent(screen.getByTestId("message-attachments"), "layout", textLayout);

    expect(scrollToIndex).toHaveBeenCalledWith({ index: 0, viewPosition: 1, animated: false });
    expect(screen.UNSAFE_getByType(FlatList).props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 1 });
  });

  it("anchors a streaming reply to the successful prompt below a retained failed send", () => {
    const scrollToIndex = jest.spyOn(FlatList.prototype, "scrollToIndex").mockImplementation(() => {});
    const failed = message({ id: "msg_failed", role: "user", text: "An earlier send", delivery: "failed" });
    const view = render(<MessageList messages={[failed, question]} chatId="chat_1" />);
    const working = { ...reply, text: "The next opening line.", isRunning: true };
    view.rerender(<MessageList messages={[failed, working, question]} chatId="chat_1" />);
    fireEvent(screen.getByTestId("assistant-text"), "layout", textLayout);

    expect(screen.getByText("An earlier send")).toBeTruthy();
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, viewPosition: 1, animated: false });
    expect(screen.UNSAFE_getByType(ScrollView).props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 2 });
  });

  it("draws a footer after the newest message, which an inverted list takes as its header", () => {
    const view = render(
      <MessageList messages={[reply, question]} chatId="chat_1" footer={<Text>Needs your approval</Text>} />,
    );

    const list = screen.UNSAFE_getByType(FlatList);
    expect(list.props.ListHeaderComponent).toBeTruthy();
    expect(list.props.ListFooterComponent).toBeUndefined();
    // Like the messages, it stays out of session replay.
    const masks = screen.UNSAFE_getAllByType(AnalyticsMask);
    expect(masks).toHaveLength(3);
    expect(masks.filter((mask) => within(mask).queryByText("Needs your approval"))).toHaveLength(1);

    view.rerender(<MessageList messages={[reply, question]} chatId="chat_1" />);
    expect(screen.queryByText("Needs your approval")).toBeNull();
    expect(screen.UNSAFE_getByType(FlatList).props.ListHeaderComponent).toBeUndefined();
    expect(screen.UNSAFE_getAllByType(AnalyticsMask)).toHaveLength(2);
  });

  it("closes the keyboard on a tap in an existing chat, and lets taps through in one that is not created yet", () => {
    const view = render(<MessageList messages={[question]} chatId="chat_1" />);
    expect(screen.UNSAFE_getByType(FlatList).props.keyboardShouldPersistTaps).toBe("never");

    view.rerender(<MessageList messages={[question]} chatId={null} />);
    expect(screen.UNSAFE_getByType(FlatList).props.keyboardShouldPersistTaps).toBe("handled");
  });

  it("puts a user message in a right-aligned bubble at most 80% wide", () => {
    render(<MessageList messages={[question]} chatId="chat_1" />);

    expect(flat(screen.getByTestId("user-message"))).toMatchObject({
      alignSelf: "flex-end",
      maxWidth: "80%",
      backgroundColor: "#FAF9F7",
      borderRadius: 18,
      paddingHorizontal: 14,
      paddingVertical: 10,
    });
    expect(flat(screen.getByText("Build an app that tracks my habits"))).toMatchObject({
      fontFamily: "Geist_400Regular",
      fontSize: 15,
      lineHeight: 22,
      color: "#242323",
    });
  });

  it("writes a reply across the full width in the 15pt text style", () => {
    render(<MessageList messages={[reply]} chatId="chat_1" />);

    expect(flat(screen.getByTestId("assistant-message"))).toMatchObject({ alignSelf: "stretch", gap: 14 });
    const [text] = screen.getAllByText("Done. It has a daily checklist.");
    expect(flat(text)).toMatchObject({
      fontFamily: "Geist_400Regular",
      fontSize: 15,
      lineHeight: 22,
      color: "#242323",
    });
  });

  it("orders a reply as its text, then its steps, then what belongs under it", () => {
    render(
      <MessageList
        messages={[reply]}
        chatId="chat_1"
        renderResults={(item) => <View testID={`results-${item.id}`} />}
      />,
    );

    const drawn = drawnTestIds(screen.getByTestId("assistant-message"))
      .filter((id) => !CONTEXT_MENU_TEST_IDS.includes(id));
    expect(drawn).toEqual(["assistant-text", "steps-block", "results-msg_reply"]);
  });

  it("asks for results under replies only", () => {
    const renderResults = jest.fn((_message: TranscriptMessage) => null);
    render(<MessageList messages={[reply, question]} chatId="chat_1" renderResults={renderResults} />);

    expect(renderResults.mock.calls.map(([item]) => item.id)).toEqual(["msg_reply"]);
  });

  it("draws no text block for a reply that has no text yet", () => {
    render(<MessageList messages={[message({ id: "msg_working", role: "assistant", text: "", isRunning: true })]} chatId="chat_1" />);

    expect(screen.queryByTestId("assistant-text")).toBeNull();
    expect(screen.getByText("Working…")).toBeTruthy();
  });

  it("draws a picture a reply made from the computer, whole, across the reply's width", () => {
    const generated = {
      id: "attachment_codex_1", label: "exec-1.png", kind: "image" as const,
      path: "data/chat-artifacts/codex/sha256/0a1b.png",
    };
    const renderComputerPhoto = jest.fn(({ label, style, fit }: ComputerPhotoRequest) => (
      <View testID={`computer-photo-${label}`} style={style} accessibilityHint={fit} />
    ));
    render(
      <MessageList
        messages={[message({ id: "msg_image", role: "assistant", text: "", attachments: [generated] })]}
        chatId="chat_1"
        renderComputerPhoto={renderComputerPhoto}
      />,
    );

    expect(renderComputerPhoto).toHaveBeenCalledWith(expect.objectContaining({ path: generated.path, label: "exec-1.png" }));
    const photo = screen.getByTestId("computer-photo-exec-1.png");
    expect(flat(photo)).toMatchObject({ width: "100%", aspectRatio: 1 });
    // A reply's picture is shown whole; a user's thumbnail may be cropped.
    expect(photo.props.accessibilityHint).toBe("contain");
    expect(flat(screen.getByTestId("message-attachments"))).toMatchObject({ maxWidth: "100%", justifyContent: "flex-start" });
  });

  it.each([
    ["Matrix Dawn wallpaper", "~/system/wallpapers/matrix-dawn.webp", "system/wallpapers/matrix-dawn.webp"],
    ["Generated boat", "/home/matrix/home/data/images/blue%20boat.png", "data/images/blue boat.png"],
    ["Versioned boat", "~/data/images/blue(boat(1)).png", "data/images/blue(boat(1)).png"],
  ])("draws %s from a Markdown image reference in an agent reply", (label, source, path) => {
    const renderComputerPhoto = jest.fn(({ label: photoLabel }: ComputerPhotoRequest) => (
      <View accessibilityLabel={photoLabel} testID="inline-reply-photo" />
    ));
    render(
      <MessageList
        messages={[message({ id: "msg_reference", role: "assistant", text: "Here it is.\n\n![" + label + "](" + source + ")\n\nThe full image." })]}
        chatId="chat_1"
        renderComputerPhoto={renderComputerPhoto}
      />,
    );

    const photo = screen.getByTestId("inline-reply-photo");
    expect(photo.props.accessibilityLabel).toBe(label);
    expect(within(screen.getByTestId("assistant-text")).queryByTestId("inline-reply-photo")).toBeNull();
    expect(renderComputerPhoto).toHaveBeenCalledWith(expect.objectContaining({ path, label, fit: "contain" }));
    expect(screen.getByText("Here it is.")).toBeTruthy();
    expect(screen.getByText("The full image.")).toBeTruthy();
    expect(screen.queryByText("!" + label)).toBeNull();
  });

  it.each([
    "Here is the boat: ![Boat](~/data/images/boat.png)",
    "- Here is the boat: ![Boat](~/data/images/boat.png)",
    "> Here is the boat: ![Boat](~/data/images/boat.png)",
    "| Caption | Image |\n| --- | --- |\n| Here is the boat: | ![Boat](~/data/images/boat.png) |",
  ])("displays an image referenced in reply text: %s", (text) => {
    const renderComputerPhoto = jest.fn(({ label }: ComputerPhotoRequest) => <View accessibilityLabel={label} />);
    render(
      <MessageList
        messages={[message({ id: "msg_reference", role: "assistant", text })]}
        chatId="chat_1"
        renderComputerPhoto={renderComputerPhoto}
      />,
    );

    expect(screen.getByLabelText("Boat")).toBeTruthy();
    expect(screen.getByText(/Here is the boat:/)).toBeTruthy();
    expect(screen.queryByText("Boat")).toBeNull();
  });

  it.each(["*", "**", "***", "~~"])("removes %s wrappers that would be empty after displaying a reply image", (mark) => {
    const renderComputerPhoto = jest.fn(({ label }: ComputerPhotoRequest) => <View accessibilityLabel={label} />);
    const text = `See ${mark}![Boat](~/data/images/boat.png)${mark} for details.`;
    render(
      <MessageList
        messages={[message({ id: "msg_reference", role: "assistant", text })]}
        chatId="chat_1"
        renderComputerPhoto={renderComputerPhoto}
      />,
    );

    expect(screen.getByLabelText("Boat")).toBeTruthy();
    expect(screen.getByText("See for details.")).toBeTruthy();
  });

  it("keeps image syntax in a code block or outside the computer scope out of the photo loader", () => {
    const renderComputerPhoto = jest.fn(() => null);
    render(
      <MessageList
        messages={[message({
          id: "msg_example",
          role: "assistant",
          text: [
            "```md", "![Sample](~/data/sample.png)", "```",
            "`![Inline example](~/data/example.png)`",
            "![Private file](file:///Users/alice/private.png)",
            "![Traversal](~/data/../sample.png)",
            "![Remote](https://external.invalid/remote.png)",
          ].join("\n"),
        })]}
        chatId="chat_1"
        renderComputerPhoto={renderComputerPhoto}
      />,
    );

    expect(renderComputerPhoto).not.toHaveBeenCalled();
    expect(screen.getByText("![Sample](~/data/sample.png)")).toBeTruthy();
  });

  it("writes system and tool messages in the subtle 13pt style, system ones centred", () => {
    render(
      <MessageList
        messages={[
          message({ id: "msg_system", role: "system", text: "Run stopped" }),
          message({ id: "msg_tool", role: "tool", text: "Tool output" }),
        ]}
        chatId="chat_1"
      />,
    );

    expect(flat(screen.getByText("Run stopped"))).toMatchObject({
      fontFamily: "Geist_400Regular", fontSize: 13, lineHeight: 18, color: "#635F5F", textAlign: "center",
    });
    expect(flat(screen.getByText("Tool output"))).toMatchObject({ fontSize: 13, color: "#635F5F" });
    expect(flat(screen.getByText("Tool output")).textAlign).toBeUndefined();
  });

  it("lets the screen draw a message that asks the person something", () => {
    const request = message({ id: "msg_request", role: "system", text: "Allow this?" });
    render(
      <MessageList
        messages={[request, question]}
        chatId="chat_1"
        renderRequest={(item) => (item.id === "msg_request" ? <Text>Approval card</Text> : null)}
      />,
    );

    expect(screen.getByText("Approval card")).toBeTruthy();
    expect(screen.queryByText("Allow this?")).toBeNull();
    expect(screen.getByText("Build an app that tracks my habits")).toBeTruthy();
  });

  it("keeps every message out of session replay", () => {
    render(<MessageList messages={[reply, question]} chatId="chat_1" />);

    expect(screen.UNSAFE_getAllByType(AnalyticsMask)).toHaveLength(2);
  });

  it("offers a message's text and the chat in the long-press menu", () => {
    render(<MessageList messages={[reply, question]} chatId="chat_1" />);

    expect(menuItemLabels(menuAround(screen.getByText("Build an app that tracks my habits")))).toEqual([
      "Copy text", "Share", "Copy chat ID",
    ]);
    const [replyText] = screen.getAllByText("Done. It has a daily checklist.");
    expect(menuItemLabels(menuAround(replyText!))).toEqual(["Copy text", "Share", "Copy chat ID"]);
    expect(screen.getAllByTestId("context-menu-share").map((share) => share.props.accessibilityValue.text)).toEqual([
      "Done. It has a daily checklist.",
      "Build an app that tracks my habits",
    ]);
  });

  it("offers a message's text but no chat ID in a chat that does not exist yet", () => {
    render(<MessageList messages={[question]} chatId={null} />);

    expect(menuItemLabels(menuAround(screen.getByText("Build an app that tracks my habits")))).toEqual(["Copy text", "Share"]);
  });

  it("offers a reply's text only once it has finished", () => {
    const working = message({ id: "msg_working", role: "assistant", text: "Adding the weekly", isRunning: true });
    const view = render(<MessageList messages={[working]} chatId="chat_1" />);

    expect(menuItemLabels(menuAround(screen.getByTestId("assistant-text")))).toEqual(["Copy chat ID"]);

    view.rerender(<MessageList messages={[{ ...working, text: "Added the weekly view.", isRunning: false }]} chatId="chat_1" />);
    expect(menuItemLabels(menuAround(screen.getByTestId("assistant-text")))).toEqual([
      "Copy text", "Share", "Copy chat ID",
    ]);
  });

  it("lifts a question's bubble alone, at its own size against the end and with its own corners", () => {
    render(<MessageList messages={[question]} chatId="chat_1" />);

    const menu = menuAround(screen.getByTestId("user-message"));
    // The row the menu measures and aligns its content in.
    let row = menu.parent;
    while (row && typeof row.props.onLayout !== "function") row = row.parent;
    expect(NativeStyleSheet.flatten(row!.props.style)).toMatchObject({ alignSelf: "stretch", alignItems: "flex-end" });
    expect(within(menu).getByTestId("context-menu-preview").props.previewModifiers).toEqual([
      contentShape(shapes.roundedRectangle({ cornerRadius: 18 }), "contextMenuPreview"),
    ]);
  });

  it("lifts a reply's text alone, not its steps and results", () => {
    render(
      <MessageList
        messages={[reply]}
        chatId="chat_1"
        renderResults={(item) => <View testID={`results-${item.id}`} />}
      />,
    );

    const menu = menuAround(screen.getByTestId("assistant-text"));
    expect(within(menu).queryByTestId("steps-block")).toBeNull();
    expect(within(menu).queryByTestId("results-msg_reply")).toBeNull();
    expect(within(menu).getByTestId("context-menu-preview").props.previewModifiers).toEqual([
      contentShape(shapes.roundedRectangle({ cornerRadius: 12 }), "contextMenuPreview"),
    ]);
    // On a card of the screen's colour, so the lift's shadow stays around the text, not over it.
    const hosted = within(menu).getByTestId("context-menu-preview").findByType(View);
    expect(NativeStyleSheet.flatten(hosted.props.style)).toMatchObject({ padding: 10, backgroundColor: "#FFFEFC" });
  });

  it("lifts a question's bubble on its own colour, with no extra fill", () => {
    render(<MessageList messages={[question]} chatId="chat_1" />);

    const hosted = within(menuAround(screen.getByTestId("user-message"))).getByTestId("context-menu-preview").findByType(View);
    expect(NativeStyleSheet.flatten(hosted.props.style)?.backgroundColor).toBeUndefined();
  });

  it("puts no menu on a message the screen draws as a request", () => {
    const request = message({ id: "msg_request", role: "system", text: "Allow this?" });
    render(
      <MessageList
        messages={[request]}
        chatId="chat_1"
        renderRequest={(item) => (item.id === "msg_request" ? <Text>Approval card</Text> : null)}
      />,
    );

    expect(screen.getByText("Approval card")).toBeTruthy();
    expect(screen.queryByTestId("context-menu")).toBeNull();
  });

  it("copies a message's text from its menu", async () => {
    render(<MessageList messages={[question]} chatId="chat_1" />);

    fireEvent.press(menuItem(screen.getByText("Build an app that tracks my habits"), "Copy text"));

    await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith("Build an app that tracks my habits"));
  });
  describe("the actions under a finished reply", () => {
    // 3:04 in the afternoon, wherever the test runs.
    const at = new Date(2026, 10, 14, 15, 4).getTime();
    const finished = { ...reply, endsTurn: true as const, createdAt: at };

    it("draws Copy, Share and the reply's time at the end of its turn", () => {
      render(
        <MessageList
          messages={[finished, question]}
          chatId="chat_1"
          renderResults={(item) => <View testID={`results-${item.id}`} />}
        />,
      );

      const drawn = drawnTestIds(screen.getByTestId("assistant-message"))
        .filter((id) => !CONTEXT_MENU_TEST_IDS.includes(id));
      expect(drawn).toEqual(["assistant-text", "steps-block", "results-msg_reply", "reply-actions"]);
      const row = within(screen.getByTestId("reply-actions"));
      expect(row.getByRole("button", { name: "Copy reply" })).toBeTruthy();
      expect(row.getByRole("button", { name: "Share reply" })).toBeTruthy();
      const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(at);
      expect(row.getByText(time)).toBeTruthy();
      expect(time).toMatch(/(3|15):04/);
    });

    it("draws them in the quiet tones the app uses for times and secondary controls", () => {
      render(<MessageList messages={[finished]} chatId="chat_1" />);

      const row = screen.getByTestId("reply-actions");
      expect(flat(row)).toMatchObject({ flexDirection: "row", alignItems: "center" });
      // Each button fills a whole fingertip's square of its own, with no overlap.
      for (const name of ["Copy reply", "Share reply"]) {
        expect(flat(within(row).getByRole("button", { name }))).toMatchObject({ width: 44, height: 44 });
      }
      const time = within(row).getByText(/04/);
      expect(flat(time)).toMatchObject({ fontSize: 13, color: "#8A8686" });
    });

    it("draws none while the reply is still coming in", () => {
      const view = render(<MessageList messages={[{ ...finished, isRunning: true }]} chatId="chat_1" />);
      expect(screen.queryByTestId("reply-actions")).toBeNull();

      view.rerender(<MessageList messages={[finished]} chatId="chat_1" />);
      expect(screen.getByTestId("reply-actions")).toBeTruthy();
    });

    it("draws none under an earlier reply of the same turn, or a reply with no text", () => {
      render(
        <MessageList
          messages={[
            message({ id: "msg_empty", role: "assistant", text: "  ", endsTurn: true }),
            { ...reply, id: "msg_earlier", createdAt: at },
          ]}
          chatId="chat_1"
        />,
      );

      expect(screen.queryByTestId("reply-actions")).toBeNull();
    });

    it("copies the reply's text", async () => {
      render(<MessageList messages={[finished]} chatId="chat_1" />);

      fireEvent.press(screen.getByRole("button", { name: "Copy reply" }));

      await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith("Done. It has a daily checklist."));
    });

    it("shares the reply's text through the system share sheet", async () => {
      const share = jest.spyOn(Share, "share").mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
      render(<MessageList messages={[finished]} chatId="chat_1" />);

      fireEvent.press(screen.getByRole("button", { name: "Share reply" }));

      await waitFor(() => expect(share).toHaveBeenCalledWith({ message: "Done. It has a daily checklist." }));
    });
  });
});

describe("MessageList motion", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetReduceMotion();
  });
  afterEach(() => {
    act(() => jest.runOnlyPendingTimers());
    cleanup();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const sending = message({ id: "msg_sending", role: "user", text: "Hi", delivery: "sending" });
  const writing = message({ id: "msg_writing", role: "assistant", text: "", isRunning: true });
  const motion = (id: string) => screen.getByTestId(`message-motion-${id}`);

  it("rises a message on its way into place above the composer", () => {
    render(<MessageList messages={[sending, reply, question]} chatId="chat_1" />);

    expect(motion("msg_sending").props.entering).toBe(messageEntering);
  });

  it("fades a reply in as it starts to be written", () => {
    render(<MessageList messages={[writing, sending, reply, question]} chatId="chat_1" />);

    expect(motion("msg_writing").props.entering).toBe(messageEntering);
  });

  // The list draws rows again as they scroll back into view; only a message
  // that is still arriving may animate, so a scroll never replays one.
  it("draws messages that have arrived as they are, sent, failed or finished", () => {
    const failed = message({ id: "msg_failed", role: "user", text: "Hello?", delivery: "failed" });
    render(<MessageList messages={[failed, reply, question]} chatId="chat_1" />);

    expect(motion("msg_failed").props.entering).toBeUndefined();
    expect(motion("msg_reply").props.entering).toBeUndefined();
    expect(motion("msg_user").props.entering).toBeUndefined();
  });

  // The messages already there step aside as they always have, so a reply
  // being written still grows a line at a time and scrolling is untouched.
  // The list unmounts rows far from view and draws them again on the way
  // back; a reply still being written must not replay its entrance then.
  it("lets a message rise in once, not again when the list draws it again after a scroll", () => {
    const view = render(<MessageList messages={[writing, sending, reply, question]} chatId="chat_1" />);
    expect(motion("msg_writing").props.entering).toBe(messageEntering);

    // Scrolled far enough that the list lets the row go, then back to it.
    view.rerender(<MessageList messages={[sending, reply, question]} chatId="chat_1" />);
    expect(screen.queryByTestId("message-motion-msg_writing")).toBeNull();
    view.rerender(<MessageList messages={[writing, sending, reply, question]} chatId="chat_1" />);

    expect(motion("msg_writing").props.entering).toBeUndefined();
  });

  it("leaves the messages already there to the list as before", () => {
    render(<MessageList messages={[sending, reply, question]} chatId="chat_1" />);

    expect(screen.UNSAFE_getByType(FlatList).props.itemLayoutAnimation).toBeUndefined();
  });

  it("only fades a new message in with reduced motion on", async () => {
    jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
    render(<MessageList messages={[sending, reply, question]} chatId="chat_1" />);
    await act(async () => {});

    expect(motion("msg_sending").props.entering).toBe(messageEnteringReduced);
  });

  it("animates a message the screen draws as a request like any other", () => {
    const request = message({ id: "msg_request", role: "assistant", text: "", isRunning: true });
    render(
      <MessageList
        messages={[request]}
        chatId="chat_1"
        renderRequest={(item) => (item.id === "msg_request" ? <Text>Approval card</Text> : null)}
      />,
    );

    expect(motion("msg_request").props.entering).toBe(messageEntering);
    expect(within(motion("msg_request")).getByText("Approval card")).toBeTruthy();
  });
});
