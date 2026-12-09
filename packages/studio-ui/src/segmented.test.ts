import { MessageSquare, SquareTerminal } from "lucide-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SegmentedControl } from "./components/form";

// The launch picker's kind switch (3b.16): people pick Terminal / Agent / Chat by icon and label,
// and keyboard users land on the checked segment. A regression that drops either shows here.
describe("SegmentedControl lg with icons", () => {
  const render = (value: "terminal" | "chat") => renderToStaticMarkup(createElement(SegmentedControl<"terminal" | "chat">, {
    label: "Open a", size: "lg", value, onChange: () => undefined,
    options: [{ value: "terminal", label: "Terminal", icon: SquareTerminal }, { value: "chat", label: "Chat", icon: MessageSquare }],
  }));

  it("draws one icon per segment at the 28px size", () => {
    const html = render("terminal");
    expect(html.match(/<svg/g)).toHaveLength(2);
    expect(html.match(/h-7 rounded-md/g)).toHaveLength(2);
  });

  it("checks and focuses only the chosen segment", () => {
    const html = render("chat");
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true" tabindex="0"[^>]*>.*Chat/);
  });
});
