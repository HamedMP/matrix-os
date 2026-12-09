// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MASCOT_HEADS } from "../../../packages/brand/src/mascot/index.js";
import { MATRIX_RABBIT_LOOK } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitAvatar } from "../../../packages/ui/src/rabbits/RabbitAvatar.js";

afterEach(cleanup);
const sky = { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" } as const;

describe("RabbitAvatar (FR-32)", () => {
  it("renders the flat rabbit at 16 px", () => {
    const { container } = render(<RabbitAvatar look={MATRIX_RABBIT_LOOK} size={16} />);
    expect(container.querySelector("svg.matrix-rabbit-flat")?.getAttribute("width")).toBe("16");
    expect(container.querySelector("img")).toBeNull();
  });

  it.each([24, 32, 48])("renders the plush head at %i px with a status dot and a fixed size", (size) => {
    const { container } = render(<RabbitAvatar look={sky} size={size} status="working" />);
    const img = container.querySelector("img")!;
    expect(img.getAttribute("src")).toBe(MASCOT_HEADS.sky.src);
    expect([img.getAttribute("width"), img.getAttribute("height")]).toEqual([String(size), String(size)]);
    expect(container.querySelector("[data-status=working]")).not.toBeNull();
  });

  it("never changes the face for status: the same head for every status", () => {
    const sources = (["none", "working", "needs_you", "done", "offline"] as const).map((status) => {
      const { container, unmount } = render(<RabbitAvatar look={sky} size={32} status={status} />);
      const src = container.querySelector("img")?.getAttribute("src");
      unmount();
      return src;
    });
    expect(new Set(sources)).toEqual(new Set([MASCOT_HEADS.sky.src]));
  });

  it("falls back to flat when the look differs from the head or the image fails", () => {
    const mismatch = render(<RabbitAvatar look={{ ...sky, accessory: "beret" }} size={48} />);
    expect(mismatch.container.querySelector("img")).toBeNull();
    mismatch.unmount();
    const { container } = render(<RabbitAvatar look={sky} size={48} label="Pixel" />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg[role=img]")?.getAttribute("aria-label")).toBe("Pixel");
  });
});
