import { expect, it } from "vite-plus/test";
import { encodeKey, KeyboardMode } from "./keyboard";

const enter = {
  type: "keydown",
  key: "Enter",
  code: "Enter",
  shiftKey: true,
  altKey: false,
  ctrlKey: false,
  repeat: false,
};
it("uses the requested keyboard dialect without changing ordinary shell input", () => {
  expect(encodeKey(enter, 0, 0)).toBeUndefined();
  expect(encodeKey(enter, 5, 2)).toBe("\x1b[13;2u");
  expect(encodeKey(enter, 0, 2)).toBe("\x1b[27;2;13~");
  expect(encodeKey({ ...enter, shiftKey: false, key: "∫", code: "KeyB", altKey: true }, 5, 0)).toBe("\x1b[98;3u");
  expect(encodeKey({ ...enter, key: "A", code: "KeyA" }, 5, 0)).toBeUndefined();
  expect(encodeKey({ ...enter, key: "A", code: "KeyA" }, 31, 0)).toBe("\x1b[97:65;2;65u");
  expect(encodeKey({ ...enter, type: "keyup" }, 3, 0)).toBe("\x1b[13;2:3u");
  expect(encodeKey({ ...enter, repeat: true, key: "ArrowDown" }, 3, 0)).toBe("\x1b[1;2:2B");
});
it("restores nested mode flags and clears underflow", () => {
  const mode = new KeyboardMode();
  mode.change(">", [5]);
  mode.change(">", [1]);
  mode.change("=", [2, 2]);
  expect(mode.flags).toBe(3);
  mode.change("=", [1, 3]);
  expect(mode.flags).toBe(2);
  mode.change("<", []);
  expect(mode.flags).toBe(5);
  mode.change("<", [100000]);
  expect(mode.flags).toBe(0);
});
