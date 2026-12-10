// @vitest-environment jsdom
// Spec 2789 §19 (ENG-767): Web Desktop and Web Canvas render Studio's shared-item tab (`__shared__`) as a built-in
// surface. Fault detected: `__shared__` not mounted with the built-in surfaces, so a view switch sends it to AppViewer
// (a `/files/__shared__` request), or the surface rendering blank outside Studio instead of saying where it opens.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { builtinSurfaceFor, isRegisteredBuiltinSurfacePath } from "../../shell/src/components/desktop/ws9-builtins";

afterEach(cleanup);

describe("Web shared-item built-in", () => {
  it("the built-in mounts register __shared__, which explains itself outside Studio", async () => {
    await import("../../shell/src/components/desktop/builtin-surface-mounts");
    for (const presentation of ["desktop", "canvas"] as const) {
      expect(isRegisteredBuiltinSurfacePath("__shared__")).toBe(true);
      const Surface = builtinSurfaceFor("__shared__")!;
      render(<Surface windowId="w1" path="__shared__" title="Shared" active visible mobile={false} presentation={presentation} close={() => undefined} />);
      expect(screen.getByRole("region", { name: "Open this shared item in Studio" })).toBeInTheDocument();
      cleanup();
    }
  });
});
