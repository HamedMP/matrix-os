import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react-native";

import { QueuedMessages, type QueuedMessagesProps } from "../components/chat/QueuedMessages";
import type { QueuedMessage } from "../lib/chat-queue";

import { flat } from "./ui-test-utils";

jest.mock("micromark", () => ({ micromark: jest.fn() }));
jest.mock("micromark-extension-gfm", () => ({ gfm: jest.fn(), gfmHtml: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 62, right: 0, bottom: 34, left: 0 }),
}));
jest.mock("@expo/ui", () => (jest.requireActual("./agent-chat-route-test-utils") as { sheetModule: () => unknown }).sheetModule());

const queued = (id: string, label: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({
  id, label, text: label, hasAttachments: false, editable: true, steerable: true, ...extra,
});
const three = [queued("one", "Find a hotel"), queued("two", "Book trains"), queued("three", "Write a packing list")];

function propsWith(overrides: Partial<QueuedMessagesProps> = {}): QueuedMessagesProps {
  return {
    messages: three, steerable: true, change: null, notice: null, disabled: false,
    onSteer: jest.fn(), onEdit: jest.fn(), onMove: jest.fn(), onDelete: jest.fn(), ...overrides,
  };
}

function renderQueue(overrides: Partial<QueuedMessagesProps> = {}) {
  const props = propsWith(overrides);
  const view = render(<QueuedMessages {...props} keyboardOpen={false} />);
  return { props, ...view };
}

const rows = () => screen.getAllByRole("button", { name: /^Queued message/ });
const openRow = (index: number) => fireEvent.press(rows()[index]!);
const actions = () => within(screen.getByTestId("queued-message-actions")).getAllByRole("button").map((button) => button.props.accessibilityLabel as string);

afterEach(cleanup);

it("lists the messages in the order they will run, and says which is which", () => {
  renderQueue({ messages: [three[0]!, queued("photo", "map.png", { hasAttachments: true })] });

  expect(screen.getByRole("header", { name: "Queued" })).toBeTruthy();
  expect(rows().map((row) => row.props.accessibilityLabel)).toEqual([
    "Queued message 1 of 2, Find a hotel",
    "Queued message 2 of 2, map.png, has attachments",
  ]);
});

it("shows nothing when nothing waits", () => {
  renderQueue({ messages: [] });

  expect(screen.queryByTestId("queued-messages")).toBeNull();
});

it("gives every row a full tap target", () => {
  renderQueue();

  expect(flat(rows()[0]!).minHeight).toBeGreaterThanOrEqual(44);
});

it.each([
  ["Steer now, Add it to what the agent is doing", "onSteer", ["two"]],
  ["Edit", "onEdit", ["two"]],
  ["Move up", "onMove", ["two", "up"]],
  ["Move down", "onMove", ["two", "down"]],
  ["Delete", "onDelete", ["two"]],
] as const)("%s acts on the row it was opened from, and closes the menu", (label, handler, args) => {
  const { props } = renderQueue();
  openRow(1);
  expect(within(screen.getByTestId("queued-message-actions")).getByText("Book trains")).toBeTruthy();

  fireEvent.press(screen.getByRole("button", { name: label }));

  expect(props[handler]).toHaveBeenCalledWith(...args);
  expect(screen.queryByTestId("queued-message-actions")).toBeNull();
});

it("offers Steer only when the run and the message allow it", () => {
  const { rerender } = renderQueue({ steerable: false });
  openRow(1);
  expect(actions()).toEqual(["Edit", "Move up", "Move down", "Delete"]);

  rerender(<QueuedMessages {...propsWith({ messages: [three[0]!, queued("two", "Ask @Ada", { steerable: false })] })} keyboardOpen={false} />);
  expect(actions()).toEqual(["Edit", "Move up", "Delete"]);
});

it("leaves out what a message cannot do", () => {
  renderQueue({ messages: [queued("one", "Scheduled check", { editable: false, steerable: false })] });
  openRow(0);

  expect(actions()).toEqual(["Delete"]);
});

it("closes the menu when its message starts, and never acts on another one", () => {
  const { rerender } = renderQueue();
  openRow(0);

  rerender(<QueuedMessages {...propsWith({ messages: three.slice(1) })} keyboardOpen={false} />);

  expect(screen.queryByTestId("queued-message-actions")).toBeNull();
});

it("marks the row being changed and holds the rest until it is answered", () => {
  renderQueue({ change: { queuedTurnId: "two", action: "delete" } });

  expect(rows().map((row) => row.props.accessibilityState)).toEqual([
    { busy: false, disabled: true }, { busy: true, disabled: true }, { busy: false, disabled: true },
  ]);
  expect(screen.getByLabelText("Deleting")).toBeTruthy();
});

it("says why a change was not made", () => {
  renderQueue({ notice: "The order could not be saved. Try again." });

  expect(screen.getByRole("alert").props.children).toBe("The order could not be saved. Try again.");
});

it("keeps to a small part of the screen, less of it above the keyboard", () => {
  const many = Array.from({ length: 20 }, (_, index) => queued(`q${index}`, `Message ${index}`));
  const props = propsWith({ messages: many });
  const { rerender } = render(<QueuedMessages {...props} keyboardOpen={false} />);
  const closed = flat(screen.getByTestId("queued-messages-list")).maxHeight as number;

  act(() => { rerender(<QueuedMessages {...props} keyboardOpen />); });

  expect(flat(screen.getByTestId("queued-messages-list")).maxHeight).toBeLessThan(closed);
  expect(rows()).toHaveLength(20);
});
