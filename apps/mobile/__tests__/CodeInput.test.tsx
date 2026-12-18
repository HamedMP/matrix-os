import { cleanup, fireEvent, render, screen } from "@testing-library/react-native";
import { useState } from "react";

import { CodeInput, type CodeInputProps } from "../components/ui/CodeInput";

import { flat } from "./ui-test-utils";

function Controlled(props: Partial<CodeInputProps>) {
  const [code, setCode] = useState(props.value ?? "");
  return (
    <CodeInput
      testID="code"
      {...props}
      value={code}
      onChangeText={(next) => {
        setCode(next);
        props.onChangeText?.(next);
      }}
    />
  );
}

const box = (index: number) => screen.getByTestId(`code-box-${index}`);

describe("CodeInput", () => {
  afterEach(cleanup);

  it("draws six 56pt boxes with a 12pt radius and a hairline border, 10pt apart", () => {
    render(<Controlled />);

    expect(flat(screen.getByTestId("code-boxes"))).toMatchObject({ flexDirection: "row", gap: 10 });
    for (let index = 0; index < 6; index += 1) {
      expect(flat(box(index))).toMatchObject({
        flex: 1,
        height: 56,
        borderRadius: 12,
        backgroundColor: "#FFFEFC",
        borderWidth: 1,
        borderColor: "#C8C6C6",
      });
    }
    expect(screen.queryByTestId("code-box-6")).toBeNull();
  });

  it("sets each digit in its own box in the 22pt medium style", () => {
    render(<Controlled value="482" />);

    expect(screen.getByTestId("code-digit-0").props.children).toBe("4");
    expect(screen.getByTestId("code-digit-2").props.children).toBe("2");
    expect(screen.queryByTestId("code-digit-3")).toBeNull();
    expect(flat(screen.getByTestId("code-digit-1"))).toMatchObject({
      fontFamily: "Geist_500Medium",
      fontSize: 22,
      lineHeight: 28,
      color: "#242323",
    });
  });

  it("marks the next box with a thicker border and a caret only while focused", () => {
    render(<Controlled value="48" />);
    expect(screen.queryByTestId("code-caret")).toBeNull();

    fireEvent(screen.getByTestId("code"), "focus");
    expect(flat(box(2))).toMatchObject({ borderWidth: 1.5, borderColor: "#242323" });
    expect(flat(box(1))).toMatchObject({ borderWidth: 1, borderColor: "#C8C6C6" });
    expect(screen.getByTestId("code-caret")).toBeTruthy();

    fireEvent(screen.getByTestId("code"), "blur");
    expect(flat(box(2))).toMatchObject({ borderWidth: 1, borderColor: "#C8C6C6" });
    expect(screen.queryByTestId("code-caret")).toBeNull();
  });

  it("keeps the last box marked once all six digits are in", () => {
    render(<Controlled value="482615" />);

    fireEvent(screen.getByTestId("code"), "focus");
    expect(flat(box(5))).toMatchObject({ borderWidth: 1.5, borderColor: "#242323" });
    expect(screen.queryByTestId("code-caret")).toBeNull();
  });

  it("draws every box's border in the danger colour when the code was wrong, and keeps the digits", () => {
    render(<Controlled value="123450" invalid />);

    fireEvent(screen.getByTestId("code"), "focus");
    for (let index = 0; index < 6; index += 1) {
      expect(flat(box(index))).toMatchObject({ borderWidth: 1.5, borderColor: "#BA5236" });
    }
    expect(screen.getByTestId("code-digit-5").props.children).toBe("0");
    expect(screen.queryByTestId("code-caret")).toBeNull();
  });

  it("keeps only digits, at most six, from what is typed or pasted", () => {
    const onChangeText = jest.fn();
    render(<Controlled onChangeText={onChangeText} />);

    fireEvent.changeText(screen.getByTestId("code"), "12 a3-4");
    expect(onChangeText).toHaveBeenLastCalledWith("1234");

    fireEvent.changeText(screen.getByTestId("code"), "123 456 789");
    expect(onChangeText).toHaveBeenLastCalledWith("123456");
  });

  it("reports a complete code once, when the sixth digit arrives", () => {
    const onComplete = jest.fn();
    render(<Controlled onComplete={onComplete} />);

    fireEvent.changeText(screen.getByTestId("code"), "12345");
    expect(onComplete).not.toHaveBeenCalled();

    fireEvent.changeText(screen.getByTestId("code"), "123456");
    expect(onComplete).toHaveBeenCalledWith("123456");

    fireEvent.changeText(screen.getByTestId("code"), "1234567");
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("is one input over the boxes that takes the number pad and one-time-code autofill", () => {
    render(<Controlled value="12" autoFocus />);

    const input = screen.getByTestId("code");
    expect(input.props).toMatchObject({
      value: "12",
      maxLength: 6,
      keyboardType: "number-pad",
      textContentType: "oneTimeCode",
      autoComplete: "one-time-code",
      autoFocus: true,
      caretHidden: true,
      accessibilityLabel: "Verification code",
    });
    expect(flat(input)).toMatchObject({ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("hides the boxes from screen readers, which read the input instead", () => {
    render(<Controlled value="12" />);

    expect(screen.getByTestId("code-boxes").props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: "no-hide-descendants",
    });
  });

  it("cannot be typed into while it is not editable", () => {
    render(<Controlled value="123456" editable={false} />);

    expect(screen.getByTestId("code").props.editable).toBe(false);
  });
});
