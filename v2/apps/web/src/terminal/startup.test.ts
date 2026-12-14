import { expect, it } from "vite-plus/test";
import { freshScreen } from "./startup";

const bytes = (s: string) => new TextEncoder().encode(s);
it("moves earlier output into history only after the entire startup sequence, across every frame boundary", () => {
  const prefix = "\x1b7\x1b[r\x1b8\x1b[?25h\x1b[?25l\x1b[?2004h\x1b[?2031h\x1b[?1004h\x1b[<u\x1b[>5u\x1b[>4;2m";
  const text = bytes("prior" + prefix + "Welcome");
  for (let i = 0; i < text.length; i++) {
    const transform = freshScreen();
    const actual = [...transform(text.subarray(0, i), 3), ...transform(text.subarray(i), 3)];
    expect(actual).toEqual([...bytes("prior" + prefix + "\n\n\n\x1b[HWelcome")]);
  }
  const other = bytes("\x1b7\x1b[r\x1b8\x1b[?2004hhello");
  expect(freshScreen()(other, 30)).toBe(other);
});
