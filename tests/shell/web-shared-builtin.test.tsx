// @vitest-environment jsdom
// Spec 2789 §19 (ENG-767): Web Desktop and Web Canvas render a Studio shared-item window (`__shared__:<locator>`, the
// path Web Studio persists for a `{ kind: "shared" }` tab) through the built-in registry. Fault detected: the window
// path not mounted with the built-in surfaces, so a view switch sends it to AppViewer (a `/files/__shared__:…`
// request), or the surface rendering blank outside Studio instead of saying where it opens.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { studioSharedPath } from "@matrix-os/ui/studio";
import { builtinSurfaceFor, isRegisteredBuiltinSurfacePath } from "../../shell/src/components/desktop/ws9-builtins";

afterEach(cleanup);

const PATH = studioSharedPath({
  kind: "shared", resourceKind: "chat", scopeId: "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a", runtimeId: "owned-ab12", ownerId: "user_Owner", authorityGeneration: 2,
})!;

describe("Web shared-item window", () => {
  it("the built-in mounts register the shared window path, which explains itself outside Studio", async () => {
    await import("../../shell/src/components/desktop/builtin-surface-mounts");
    for (const presentation of ["desktop", "canvas"] as const) {
      expect(isRegisteredBuiltinSurfacePath(PATH)).toBe(true);
      const Surface = builtinSurfaceFor(PATH)!;
      render(<Surface windowId="w1" path={PATH} title="Shared" active visible mobile={false} presentation={presentation} close={() => undefined} />);
      expect(screen.getByRole("region", { name: "Open this shared item in Studio" })).toBeInTheDocument();
      cleanup();
    }
  });
});
