import { describe, expect, it } from "vitest";
import { parseApps } from "@desktop/renderer/src/features/apps/apps.api";

// ENG-764 Codex r10 P2-5 (data half). Outcome: Electron Desktop's Apps pane can tell an app the
// owner made from a Matrix Store install. Fault: parseApps kept only "Matrix ships it" from the
// manifest's author text, so a starter (author "Matrix OS") and a community install looked owner-made.
describe("Electron app catalog: where an app came from", () => {
  it("keeps the gateway's origin when it is one of the three, and drops anything else", () => {
    const apps = parseApps([
      { slug: "notes", name: "Notes", origin: "system", author: "system" },
      { slug: "folio", name: "Folio", origin: "store", author: "Matrix OS" },
      { slug: "budget", name: "Budget", origin: "owner" },
      // A gateway from before the field, and values no gateway sends.
      { slug: "legacy", name: "Legacy", author: "system" },
      { slug: "odd", name: "Odd", origin: "publisher" },
      { slug: "odder", name: "Odder", origin: { kind: "store" } },
    ]);
    expect(apps).toEqual([
      { slug: "notes", name: "Notes", origin: "system", builtIn: true },
      { slug: "folio", name: "Folio", origin: "store" },
      { slug: "budget", name: "Budget", origin: "owner" },
      { slug: "legacy", name: "Legacy", builtIn: true },
      { slug: "odd", name: "Odd" },
      { slug: "odder", name: "Odder" },
    ]);
  });

  it("does not mark a Store install as shipped by Matrix because its manifest says so", () => {
    expect(parseApps([{ slug: "garden", name: "Garden", origin: "store", author: "system" }])).toEqual([{ slug: "garden", name: "Garden", origin: "store" }]);
  });
});
