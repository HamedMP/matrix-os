// @vitest-environment jsdom
// Spec 2797 → "Every number comes from a binding" and Component registry →
// Contract: a block reads only the bindings its manifest declares, and the
// shapes it declares describe the data it actually draws. Faults caught: a
// block reading an undeclared data key (the validator could not prove the
// binding), a sample that does not fit the declared shape (the kernel would be
// taught a binding the gateway rejects), a sample that falls into the empty state.
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { DataShape } from "@matrix-os/contracts/blackboard";
import { BLOCK_SAMPLES, BlockThemeProvider, BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A sample value fits a declared shape. `any` and streams accept anything. */
function fits(value: unknown, shape: DataShape): boolean {
  switch (shape.kind) {
    case "any":
    case "stream":
      return true;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "date":
      return (typeof value === "string" && !Number.isNaN(Date.parse(value))) || typeof value === "number";
    case "tree":
      return isRecord(value) || Array.isArray(value);
    case "rows":
    case "series":
      return Array.isArray(value) && value.every((item) => fits(item, shape.of));
    case "record":
      return isRecord(value) && Object.entries(shape.fields).every(([field, fieldShape]) => fits(value[field], fieldShape));
  }
}

describe("bindings", () => {
  it.each(BUILT_IN_BLOCKS.map((block) => [block.manifest.type, block] as const))("%s gets sample data that fits its declared shapes", (type, block) => {
    const sample = BLOCK_SAMPLES[type]!;
    for (const key of Object.keys(sample.data)) {
      expect(Object.keys(block.manifest.binds), `${type} sample binds ${key}`).toContain(key);
      expect(fits(sample.data[key], block.manifest.binds[key]!), `${type}.${key}`).toBe(true);
    }
  });

  it.each(BUILT_IN_BLOCKS.map((block) => [block.manifest.type, block] as const))("%s reads only declared bindings and draws its sample as ready", (type, block) => {
    const sample = BLOCK_SAMPLES[type]!;
    const read = new Set<string>();
    const data = new Proxy(sample.data, {
      get(target, key, receiver) {
        if (typeof key === "string") read.add(key);
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const { container } = render(
      <BlockThemeProvider theme={{ preset: "night" }}>
        <BlockView definition={block} node={{ id: "n_sample", type, props: sample.props }} data={data} status="ready" width={block.manifest.size.idealSpan * 80} onEvent={() => undefined} />
      </BlockThemeProvider>,
    );
    expect([...read].filter((key) => !Object.hasOwn(block.manifest.binds, key))).toEqual([]);
    expect(container.querySelector("[data-block-state]")?.getAttribute("data-block-state")).toBe("ready");
  });
});
