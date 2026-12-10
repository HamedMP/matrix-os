// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { setReduceMotion, useReduceMotion } from "../../packages/ui/src/studio/reduce-motion";

// t14m 3g.13 Motion: Reduce motion is System (follow the OS, default) / On / Off, stored locally until the owner UI
// config exists. On marks <html data-studio-motion="reduce">, Off marks "full", System leaves it unmarked so the OS
// media query decides. Faults: the choice not surviving a reload; System overriding the OS.
afterEach(() => { act(() => setReduceMotion("system")); localStorage.clear(); });

it("defaults to System, marks On and Off on the root, and remembers the choice", () => {
  const { result } = renderHook(() => useReduceMotion());
  expect(result.current[0]).toBe("system");
  expect(document.documentElement.hasAttribute("data-studio-motion")).toBe(false);
  act(() => result.current[1]("on"));
  expect(result.current[0]).toBe("on");
  expect(document.documentElement.getAttribute("data-studio-motion")).toBe("reduce");
  expect(localStorage.getItem("matrix.studio.reduceMotion")).toBe("on");
  act(() => result.current[1]("off"));
  expect(document.documentElement.getAttribute("data-studio-motion")).toBe("full");
  act(() => result.current[1]("system"));
  expect(document.documentElement.hasAttribute("data-studio-motion")).toBe(false);
  expect(localStorage.getItem("matrix.studio.reduceMotion")).toBeNull();
});
