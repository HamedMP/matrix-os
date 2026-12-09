import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isRabbitFur, needTone } from "./components/rabbit";

// Every fur a rabbit can have draws a plush head, and the need meter warns under half.
const root = resolve(__dirname, "..");
// Mirrors RABBIT_FUR_COLOURS in @matrix-os/contracts/rabbits (studio-ui does not depend on contracts).
const RABBIT_FUR_COLOURS = [
  "cream", "sky", "gold", "coral", "leaf", "lilac", "tangerine", "teal",
  "plum", "sage", "dusty_pink", "navy", "mint", "terracotta", "cocoa",
] as const;

describe("studio-ui rabbit parts", () => {
  it("has a small plush head for every fur colour the contract allows", () => {
    for (const fur of RABBIT_FUR_COLOURS) {
      expect(isRabbitFur(fur), fur).toBe(true);
      const file = join(root, "src/assets/mascots/heads", `${fur.replace("_", "-")}.webp`);
      expect(existsSync(file), fur).toBe(true);
      expect(readFileSync(file).length, fur).toBeLessThan(12_000);
    }
    expect(isRabbitFur("toString")).toBe(false);
  });

  it("turns the need meter orange under half", () => {
    expect(needTone(90)).toBe("ok");
    expect(needTone(50)).toBe("ok");
    expect(needTone(49)).toBe("low");
  });
});
