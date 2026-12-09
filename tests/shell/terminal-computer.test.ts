// @vitest-environment jsdom
// requests/ws15-web-terminal-computer-handoff.md: a provider terminal carries the computer it was created on
// (`/vm/<handle>[?runtime=<slot>]`). The Studio host must not queue it against another document computer.
import { afterEach, describe, expect, it } from "vitest";
import { gatewayIsThisComputer } from "../../shell/src/lib/terminal-computer";

afterEach(() => { window.history.replaceState(null, "", "/"); });

describe("gatewayIsThisComputer", () => {
  it("matches the document's handle and runtime slot", () => {
    window.history.replaceState(null, "", "/vm/design?runtime=review");
    expect(gatewayIsThisComputer("/vm/design?runtime=review")).toBe(true);
    window.history.replaceState(null, "", "/vm/design/projects/shared?runtime=review");
    expect(gatewayIsThisComputer("/vm/design?runtime=review")).toBe(true);
    window.history.replaceState(null, "", "/vm/design");
    expect(gatewayIsThisComputer("/vm/design")).toBe(true);
  });

  it("rejects another handle, another slot, the root document, or a non-canonical gateway", () => {
    window.history.replaceState(null, "", "/vm/shared-team");
    expect(gatewayIsThisComputer("/vm/design?runtime=review")).toBe(false);
    window.history.replaceState(null, "", "/vm/design");
    expect(gatewayIsThisComputer("/vm/design?runtime=review")).toBe(false);
    window.history.replaceState(null, "", "/");
    expect(gatewayIsThisComputer("/vm/design")).toBe(false);
    window.history.replaceState(null, "", "/vm/design");
    for (const bad of ["https://evil.test/vm/design", "/vm/design?runtime=primary", "/vm/design/x", "/vm/de sign"]) {
      expect(gatewayIsThisComputer(bad)).toBe(false);
    }
  });
});
