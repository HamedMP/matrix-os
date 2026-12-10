// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { studioPermissionModeLabel } from "../../../packages/ui/src/chat/composer/permission-mode-label.js";
import { WebStudioContextRow } from "../../../shell/src/components/chat/WebStudioComposerParts.js";

afterEach(cleanup);

// Fault (referee, 3b.2 on QA :3890): the Studio context row read "Supervised" where Figma 3b.2 (3034:456) says
// "Ask before commands"; other modes keep their title-cased names.
it("words Supervised the way Figma 3b.2 does in Studio", () => {
  expect(studioPermissionModeLabel("supervised")).toBe("Ask before commands");
  expect(studioPermissionModeLabel("full_access")).toBe("Full Access");
});

it("shows Ask before commands in the Web Studio context row", () => {
  const providerState = {
    selectionAvailable: true, selectPermissionMode: vi.fn(),
    selected: { permissionMode: "supervised", permissionModes: ["supervised", "full_access"] },
  };
  render(<WebStudioContextRow providerState={providerState as never} permissionModeRequest={0} />);
  expect(screen.getByTestId("composer-context-row").textContent).toContain("Ask before commands");
  expect(screen.getByTestId("composer-context-row").textContent).not.toContain("Supervised");
});
