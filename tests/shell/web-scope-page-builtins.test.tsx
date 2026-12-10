// @vitest-environment jsdom
// Sidebar slice 5 (Figma 97.3, 97.5): Web Desktop and Web Canvas render Studio's space and computer pages as built-in
// surfaces. Fault detected: `__space__` / `__computer__` not mounted with the built-in surfaces, so a view switch sends
// them to AppViewer (a `/files/__space__` request), or the surface rendering blank outside Studio instead of saying
// where the page lives.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { builtinSurfaceFor, isRegisteredBuiltinSurfacePath } from "../../shell/src/components/desktop/ws9-builtins";

afterEach(cleanup);

describe("Web scope page built-ins", () => {
  it("the built-in mounts register __space__, __computer__ and __queue__, which explain themselves outside Studio", async () => {
    await import("../../shell/src/components/desktop/builtin-surface-mounts");
    for (const presentation of ["desktop", "canvas"] as const) {
      for (const [path, title] of [["__space__", "Open this space in Studio"], ["__computer__", "Open this computer in Studio"], ["__queue__", "Open this queue in Studio"]] as const) {
        expect(isRegisteredBuiltinSurfacePath(path)).toBe(true);
        const Surface = builtinSurfaceFor(path)!;
        render(<Surface windowId="w1" path={path} title="Page" active visible mobile={false} presentation={presentation} close={() => undefined} />);
        expect(screen.getByRole("region", { name: title })).toBeInTheDocument();
        cleanup();
      }
    }
  });
});
