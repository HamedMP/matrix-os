// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatMessageFileLink } from "@matrix-os/ui";

afterEach(cleanup);

const px = (value: string) => Number.parseFloat(value || "0") || 0;

// Fault: the inline file chip inside a reply is a 36px button, taller than the 20px text line, so it pushes the
// paragraph's line spacing apart (referee, 3c74c669e7 Dark 04).
it("fits a reply's text line and still opens the file", () => {
  const onOpen = vi.fn();
  render(<p>The <ChatMessageFileLink path="plugins/README.md" label="README.md" onOpen={onOpen} /> explains plugins.</p>);
  const chip = screen.getByRole("button", { name: "Open README.md" });
  const style = chip.style;
  const box = px(style.lineHeight) + px(style.paddingTop) + px(style.paddingBottom) + 2 * px(style.borderWidth || style.border.split(" ")[0]);
  expect(px(style.lineHeight)).toBeGreaterThan(0);
  expect(box).toBeLessThanOrEqual(20);
  expect(style.verticalAlign).toBe("baseline");
  fireEvent.click(chip);
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(chip.getAttribute("title")).toBe("plugins/README.md");
});
