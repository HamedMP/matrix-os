import { fireEvent, render, screen } from "@testing-library/react-native";
import * as Clipboard from "expo-clipboard";
import { Linking, View } from "react-native";

import { renderChatMarkdown, type ChatMarkdownTheme } from "../lib/chat-markdown";
import { isChatFileCode, isChatFileLink } from "../lib/computer-files";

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

const open = jest.fn();

function draw(text: string, files = true) {
  return render(
    <View>{renderChatMarkdown(text, theme, [], undefined, undefined, files ? { isLink: isChatFileLink, isCode: isChatFileCode, open } : undefined)}</View>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});

describe("file links", () => {
  it.each([
    ["a plain link", "See [the plan](docs/plan.md:42).", "the plan", "docs/plan.md:42"],
    ["a link in bold", "**See [the plan](docs/plan.md)**", "the plan", "docs/plan.md"],
    ["a link in italics", "*[the plan](docs/plan.md)*", "the plan", "docs/plan.md"],
    ["a link in a list", "- [the plan](docs/plan.md)", "the plan", "docs/plan.md"],
    ["a link in a heading", "## [the plan](docs/plan.md)", "the plan", "docs/plan.md"],
    ["a name in code", "[`plan.md`](docs/plan.md)", "plan.md", "docs/plan.md"],
    ["a name in bold", "[**plan.md**](docs/plan.md)", "plan.md", "docs/plan.md"],
    ["a path with brackets", "[route](app/(tabs)/index.tsx)", "route", "app/(tabs)/index.tsx"],
    ["a path in angle brackets", "[plan](<docs/plan B.md>)", "plan", "docs/plan B.md"],
    ["a link with a title", "[plan](docs/plan.md \"The plan\")", "plan", "docs/plan.md"],
    ["a picture", "![logo](docs/logo.png)", "logo", "docs/logo.png"],
    ["a path in code", "Saved `docs/plan.md`.", "docs/plan.md", "docs/plan.md"],
    ["a path in bold code", "**`docs/plan.md`**", "docs/plan.md", "docs/plan.md"],
  ])("opens %s", (_name, text, label, target) => {
    draw(text);

    fireEvent.press(screen.getByRole("link", { name: label }));

    expect(open).toHaveBeenCalledWith(target);
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it.each(["file:///etc/passwd", "../secrets.md", "/etc/passwd", "javascript:alert(1)", "matrixos://auth"])(
    "leaves %s as text", (target) => {
      draw(`[open](${target})`);

      expect(screen.getByText("open")).toBeTruthy();
      expect(screen.queryByRole("link")).toBeNull();
    },
  );

  it("still opens a web page in the browser", () => {
    draw("[site](https://matrix-os.com/a_(b))");

    fireEvent.press(screen.getByRole("link", { name: "site" }));

    expect(Linking.openURL).toHaveBeenCalledWith("https://matrix-os.com/a_(b)");
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["plan.md", "/etc/hosts.conf", "https://example.com/a.md"])("still copies %s written as code", (code) => {
    draw(`Run \`${code}\``);

    fireEvent.press(screen.getByText(code));

    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(code);
    expect(open).not.toHaveBeenCalled();
  });

  it("are text where files cannot be opened", () => {
    draw("[plan](docs/plan.md) and `docs/plan.md`", false);

    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.press(screen.getByText("docs/plan.md"));
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("docs/plan.md");
  });
});
