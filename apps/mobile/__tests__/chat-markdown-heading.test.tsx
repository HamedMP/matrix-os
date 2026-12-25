import { render, screen } from "@testing-library/react-native";
import { StyleSheet, View } from "react-native";

import { renderChatMarkdown, type ChatMarkdownTheme } from "../lib/chat-markdown";

const theme: ChatMarkdownTheme = {
  textStyle: { fontFamily: "body", fontSize: 15, lineHeight: 22, color: "#000" },
  mutedColor: "#666",
  linkColor: "#00f",
  codeBackground: "#eee",
  codeBorderColor: "#ccc",
  monoFontFamily: "mono",
  boldFontFamily: "bold",
  headingFontFamily: "heading",
};
const styleOf = (text: string) => StyleSheet.flatten(screen.getByText(text).props.style);

it("draws the words of a heading in the heading's own size and weight", () => {
  render(<View>{renderChatMarkdown("# Launch plan\n## Next **steps** and [site](https://matrix-os.com)\nThe text.", theme)}</View>);

  expect(styleOf("Launch plan")).toMatchObject({ fontFamily: "heading", fontSize: 22 });
  expect(styleOf("Launch plan").lineHeight).toBeGreaterThan(22);
  expect(styleOf("steps")).toMatchObject({ fontFamily: "bold", fontSize: 19 });
  expect(styleOf("site")).toMatchObject({ fontFamily: "heading", fontSize: 19, color: "#00f" });
  expect(styleOf("The text.")).toMatchObject({ fontFamily: "body", fontSize: 15 });
  expect(screen.getAllByRole("header")).toHaveLength(2);
});
