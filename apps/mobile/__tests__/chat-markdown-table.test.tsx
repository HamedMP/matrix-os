import { fireEvent, render, screen, within } from "@testing-library/react-native";
import { StyleSheet, Text, View } from "react-native";

import { FadeInText } from "../lib/chat-fade-in-text";
import { renderChatMarkdown, type ChatMarkdownTheme } from "../lib/chat-markdown";
import type { TextFade } from "../lib/chat-text-fade";

const theme: ChatMarkdownTheme = {
  textStyle: { fontSize: 15, color: "#000" },
  mutedColor: "#666",
  linkColor: "#00f",
  codeBackground: "#eee",
  codeBorderColor: "#ccc",
  monoFontFamily: "mono",
  boldFontFamily: "bold",
  headingFontFamily: "heading",
};

function reply(text: string, fades: TextFade[] = []) {
  return <View>{renderChatMarkdown(text, theme, fades)}</View>;
}

it("renders separate headers and horizontal scrolling, applying each column's alignment", () => {
  render(reply([
    "Release options",
    "",
    "| Build | Status | Minutes | Owner |",
    ":--- | :---: | ---: | ---",
    "Beta | **Ready** | 12 | `mobile`",
    "",
    "Choose an option.",
  ].join("\n")));

  const table = screen.getByTestId("chat-markdown-table");
  const cells = within(table);
  expect(table.props.horizontal).toBe(true);
  expect(cells.getAllByRole("header")).toHaveLength(4);
  expect(StyleSheet.flatten(cells.getByRole("header", { name: "Status" }).props.style)).toMatchObject({
    textAlign: "center", fontFamily: theme.boldFontFamily,
  });
  expect(StyleSheet.flatten(cells.getByRole("header", { name: "Minutes" }).props.style)).toMatchObject({ textAlign: "right" });
  expect(cells.getByText("12")).toBeTruthy();
  expect(StyleSheet.flatten(cells.getByText("Ready").props.style)).toMatchObject({ fontFamily: theme.boldFontFamily });
  expect(StyleSheet.flatten(cells.getByText("mobile").props.style)).toMatchObject({ fontFamily: theme.monoFontFamily });
  expect(screen.queryByText(/:---/)).toBeNull();
  expect(within(table).queryByText("Choose an option.")).toBeNull();
  expect(screen.getByText("Choose an option.")).toBeTruthy();
});

it("gives headers and rows the same column width as the viewport changes", () => {
  render(reply([
    "| Trail | Season |",
    "| --- | :---: |",
    "| Mossbell Loop | Spring |",
    "| Silverfern Path |",
  ].join("\n")));

  const table = screen.getByTestId("chat-markdown-table");
  const cellWidths = () => within(table).UNSAFE_getAllByType(Text)
    .map((cell) => StyleSheet.flatten(cell.props.style))
    .filter((style) => style?.textAlign !== undefined)
    .map((style) => style.width);

  fireEvent(table, "layout", { nativeEvent: { layout: { width: 202 } } });
  expect(cellWidths()).toEqual([120, 120, 120, 120, 120]);

  fireEvent(table, "layout", { nativeEvent: { layout: { width: 362 } } });
  expect(cellWidths()).toEqual([180, 180, 180, 180, 180]);
});

it.each(["\n", "\r\n", "\r"])("keeps escaped pipes and uneven rows with %j line endings", (newline) => {
  render(reply([
    "| Name | Value |",
    "| --- | --- |",
    "| A\\|B | code `\\|` | ignored |",
    "| Single cell |",
    "> Outside the table",
  ].join(newline)));

  const table = within(screen.getByTestId("chat-markdown-table"));
  expect(table.getByText("A|B")).toBeTruthy();
  expect(StyleSheet.flatten(table.getByText("|").props.style)).toMatchObject({ fontFamily: theme.monoFontFamily });
  expect(table.getByText("Single cell")).toBeTruthy();
  expect(table.queryByText("ignored")).toBeNull();
  expect(table.queryByText(/Outside the table/)).toBeNull();
  expect(screen.getByText(/Outside the table/)).toBeTruthy();
});

it("leaves ordinary pipe text, mismatched separators, and fenced examples as text", () => {
  render(reply("Shell | Tools\n| --- |\n\n```md\n| Header |\n| --- |\n```"));

  expect(screen.queryByTestId("chat-markdown-table")).toBeNull();
  expect(screen.getByText("Shell | Tools")).toBeTruthy();
  expect(screen.getByText(/\| Header \|/)).toBeTruthy();
});

it("renders a table as it streams and fades the visible cell text at its original source position", () => {
  const header = "\uFEFF| Service | Status |";
  const { rerender } = render(reply(`${header}\n| --- |`));
  expect(screen.queryByTestId("chat-markdown-table")).toBeNull();

  const text = `${header}\n| --- | --- |\n| App | **A\\|BC**`;
  rerender(reply(text, [{ from: text.indexOf("BC"), revealedAt: 0 }]));

  const table = within(screen.getByTestId("chat-markdown-table"));
  expect(table.getByRole("header", { name: "Service" })).toBeTruthy();
  expect(table.getByText("App")).toBeTruthy();
  expect(screen.UNSAFE_getAllByType(FadeInText).map((node) => node.props.children)).toEqual(["BC"]);
});
