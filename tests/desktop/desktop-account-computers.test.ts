// Outcome: Electron's Inbox computer filter lists every computer on the account (QA: Main + QA Laptop), plus This
// computer and SSH machines, not only those the sidebar lists. Faults detected: a runtime computer missing from the
// filter; ids that do not match the sidebar's (`computer:<slot>`), so choosing one filters everything out; an invalid
// slot crashing the Inbox; raw platform labels instead of display names.
import { describe, expect, it } from "vitest";
import { desktopAccountComputers } from "@desktop/renderer/src/features/studio/desktop-account-computers";

describe("desktopAccountComputers", () => {
  it("maps runtime computers to Studio ids and display names, then This computer and SSH", () => {
    const runtime = [{ runtimeSlot: "primary", label: "Main Computer" }, { runtimeSlot: "qa-laptop", label: "QA Laptop" }, { runtimeSlot: "Bad Slot!", label: "x" }];
    const local = [{ id: "local", label: "This Mac" }, { id: "ssh:vps", label: "vps" }];
    expect(desktopAccountComputers(runtime, local)).toEqual([
      { id: "computer:primary", label: "Main computer" },
      { id: "computer:qa-laptop", label: "QA Laptop" },
      { id: "local", label: "This Mac" },
      { id: "ssh:vps", label: "vps" },
    ]);
  });
});
