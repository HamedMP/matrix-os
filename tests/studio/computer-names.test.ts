// Copy P1 (bugs/visual-copy-studio-shell.md #1): the same computer read "Main Computer" in Studio and "Main
// computer" elsewhere (Figma uses sentence case). Studio shows the platform's fixed labels in sentence case;
// a name the owner chose is shown as typed.
import { describe, expect, it } from "vitest";
import { computersToTree, displayComputerName, localComputerLabel } from "@matrix-os/ui/studio";

describe("computer display names", () => {
  it("sentence-cases the platform's fixed labels and keeps owner-chosen names", () => {
    expect(displayComputerName("Main Computer")).toBe("Main computer");
    expect(displayComputerName("Preview Computer")).toBe("Preview computer");
    expect(displayComputerName("Additional Computer")).toBe("Additional computer");
    expect(displayComputerName("Own Computer")).toBe("Own computer");
    expect(displayComputerName("Hamed's Build Box")).toBe("Hamed's Build Box");
  });

  // Hamed 15:2x (t14m): the local computer is 'This computer' on every OS; the OS shows only as an icon or subtitle.
  it("names this device 'This computer' on every OS", () => {
    expect(localComputerLabel("MacIntel")).toBe("This computer");
    expect(localComputerLabel("Win32")).toBe("This computer");
    expect(localComputerLabel("Linux x86_64")).toBe("This computer");
  });

  it("the fleet tree shows sentence-case labels", () => {
    const tree = computersToTree({
      order: ["computer:main"],
      computers: { "computer:main": { id: "computer:main", slot: "primary", label: "Main Computer", matrixKind: "main", connection: "connected", sessions: [] } },
    } as never, Date.now());
    expect(tree.map((computer) => computer.label)).toEqual(["Main computer"]);
  });
});
