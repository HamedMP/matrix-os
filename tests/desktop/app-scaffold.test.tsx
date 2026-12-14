// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "@renderer/App";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("desktop app scaffold", () => {
  it("renders the initial app shell", () => {
    vi.stubGlobal("operator", {
      invoke: vi.fn(async (channel: string) => {
        if (channel === "auth:status") return new Promise(() => undefined);
        if (channel === "update:get-state") return { status: "disabled" };
        if (channel === "update:get-whats-new") return { release: null, shouldOpen: false };
        return null;
      }),
      on: vi.fn(() => () => undefined),
    });
    const { container } = render(createElement(App));
    expect(container.firstElementChild?.getAttribute("style")).toContain("var(--bg-app)");
    expect(screen.getByRole("status", { name: "Connecting to your Matrix computer" })).toBeTruthy();
  });

  it("keeps Node globals out of the sandboxed renderer tsconfig", () => {
    const rendererConfig = JSON.parse(readFileSync(join(process.cwd(), "desktop/tsconfig.json"), "utf8"));
    const nodeConfig = JSON.parse(readFileSync(join(process.cwd(), "desktop/tsconfig.node.json"), "utf8"));

    expect(rendererConfig.compilerOptions.types).toEqual([]);
    expect(rendererConfig.include).toEqual(["src/renderer/src/**/*", "src/shared/**/*"]);
    expect(nodeConfig.compilerOptions.types).toEqual(["node"]);
    expect(nodeConfig.include).toContain("src/main/**/*");
    expect(nodeConfig.include).toContain("src/preload/**/*");
  });
});
