// @vitest-environment jsdom
// Spec 2797 plan → A4: a flag-gated gallery shows every block in every theme
// for review and screenshots. Faults caught: the page showing while the
// blackboard-shell flag is off, a block missing from the gallery, a theme
// switch that does not reach the blocks.
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FeatureFlagListener, FeatureFlagSource } from "@matrix-os/ui/feature-flags";
import { BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";
import { BlockGallery } from "../../../shell/src/blackboard/gallery/BlockGallery";

afterEach(cleanup);

function flags(): FeatureFlagSource & { set(value: boolean): void } {
  let listener: FeatureFlagListener | undefined;
  return {
    subscribe(_key, next) {
      listener = next;
      return () => undefined;
    },
    set(value) {
      act(() => listener?.(value));
    },
  };
}

describe("block gallery", () => {
  it("shows nothing while the flag loads and says it is unavailable when off", () => {
    const source = flags();
    const { container } = render(<BlockGallery featureFlags={source} />);
    expect(container.textContent).toBe("");
    source.set(false);
    expect(screen.getByText(/not available/i)).toBeTruthy();
    expect(container.querySelector("[data-block-type]")).toBeNull();
  });

  it("shows every built-in block when the flag is on", () => {
    const source = flags();
    const { container } = render(<BlockGallery featureFlags={source} />);
    source.set(true);
    for (const { manifest } of BUILT_IN_BLOCKS) {
      expect(container.querySelector(`[data-gallery-block="${manifest.type}"]`), manifest.type).not.toBeNull();
    }
  });

  it("switches every block to the chosen theme", () => {
    const { container } = render(<BlockGallery />);
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    expect(screen.getByRole("radio", { name: "Paper" }).getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector("[data-blackboard-theme]")?.getAttribute("data-blackboard-theme")).toBe("paper");
  });
});
