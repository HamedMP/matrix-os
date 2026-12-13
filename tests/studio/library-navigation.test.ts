import { describe, expect, it } from "vitest";
import {
  arrange,
  changeBinding,
  defaults,
  interpret,
  moveTab,
  nextPreview,
} from "../../packages/ui/src/studio/shell/library-navigation";

describe("Library navigation", () => {
  it("keeps a single disposable preview and never replaces an engaged or dirty tab", () => {
    expect(nextPreview("a", "b", false, [])).toEqual({ preview: "b", close: "a" });
    expect(nextPreview("a", "b", true, []).close).toBeNull();
    expect(nextPreview("a", "b", false, ["a"]).close).toBeNull();
    expect(nextPreview(null, "b", false, []).close).toBeNull();
  });
  it("reconciles visible ids, moves inside a pin group and keeps pins first", () => {
    const ids = arrange(["a", "b", "c", "new"], ["gone", "b", "a"], ["c"]);
    expect(ids).toEqual(["c", "b", "a", "new"]);
    expect(moveTab(ids, "a", 0, ["c"])).toEqual(["c", "a", "b", "new"]);
    expect(moveTab(ids, "c", 2, ["c"])).toEqual(ids);
  });
  it("swaps number and close keys together without stealing option text input", () => {
    const keys = changeBinding(defaults, "top", "Alt");
    expect(keys.left).toBe("Meta");
    expect(interpret(keys, "Alt", "Digit2", false)).toEqual({ target: "top", key: "2" });
    expect(interpret(keys, "Meta", "KeyW", false)).toEqual({ target: "left", key: "W" });
    expect(interpret(defaults, "Alt", "KeyC", false)).toEqual({ target: "directory", key: "C" });
    expect(interpret(defaults, "Alt", "KeyC", true)).toBeNull();
    expect(interpret(defaults, "Alt", "Digit0", false)).toEqual({ target: "computer", key: "0" });
    expect(interpret(defaults, "Ctrl", "Digit1", false)).toEqual({ target: "space", key: "1" });
    expect(interpret(defaults, "Meta+Alt", "Digit4", false)).toEqual({ target: "view", key: "4" });
  });
});
