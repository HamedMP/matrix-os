import { fireEvent, render, screen } from "@testing-library/react-native";

import { CreditNotice } from "../components/chat/CreditNotice";

describe("M5.10 Out of credit", () => {
  it("says the message is kept and offers the person's own account first", () => {
    const onAction = jest.fn();
    render(<CreditNotice code="insufficient_credit" accounts={[{ id: "claude_1", label: "Claude" }]} onAction={onAction} />);

    expect(screen.getByRole("header", { name: "Matrix AI credit is used up" })).toBeTruthy();
    expect(screen.getByText("Message saved · nothing charged without asking.")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Use my Claude account" }));
    expect(onAction).toHaveBeenLastCalledWith({ kind: "account", id: "claude_1", label: "Use my Claude account" });
    fireEvent.press(screen.getByRole("button", { name: "Choose another model" }));
    expect(onAction).toHaveBeenLastCalledWith({ kind: "choose", id: "choose", label: "Choose another model" });
  });

  it("offers only another model when the person has no ready account of their own", () => {
    render(<CreditNotice code="budget_exceeded" accounts={[]} onAction={jest.fn()} />);
    expect(screen.getByText("Your monthly AI budget is reached")).toBeTruthy();
    expect(screen.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Choose another model"]);
  });
});
