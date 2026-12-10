jest.mock("../components/ui/Sheet", () => {
  const { View } = require("react-native");
  return { Sheet: ({ visible, children }: { visible: boolean; children: React.ReactNode }) => (visible ? <View>{children}</View> : null) };
});
import { fireEvent, render, screen } from "@testing-library/react-native";
import { chatMemoryView } from "@matrix-os/contracts/mobile";

import { ChatMemorySheet } from "../components/chat/ChatMemorySheet";

describe("M5.9 Memory controls", () => {
  it("shows the per-chat save switch and turns it off", () => {
    const onSaveChange = jest.fn();
    render(
      <ChatMemorySheet
        visible
        onClose={jest.fn()}
        view={chatMemoryView({ learning: "on", shared: false, revision: 3 })!}
        onSaveChange={onSaveChange}
      />,
    );
    expect(screen.getByRole("header", { name: "Memory" })).toBeTruthy();
    expect(screen.getByText("You can review each item later")).toBeTruthy();
    const save = screen.getByRole("switch", { name: "Save what I learn here" });
    expect(save.props.accessibilityState).toMatchObject({ checked: true });
    fireEvent.press(save);
    expect(onSaveChange).toHaveBeenCalledWith(false);
  });

  it("says what off means: nothing is remembered, what Matrix knows is still used", () => {
    render(
      <ChatMemorySheet visible onClose={jest.fn()} view={chatMemoryView({ learning: "off", shared: false, revision: 4 })!} onSaveChange={jest.fn()} />,
    );
    expect(screen.getByText("Matrix won't remember anything from this chat. It can still use what it already knows.")).toBeTruthy();
  });
});
