import { afterEach, describe, expect, it, vi } from "vitest";
import { listApps } from "../../shell/src/api/apps";

afterEach(() => { vi.restoreAllMocks(); });

// ENG-764 Codex r10 P2-5 (data half). Outcome: the Web Apps pane can tell an app the owner made
// from a Matrix Store install. Fault: the Web catalog had only the manifest's author text, and
// passed whatever else the gateway row carried into UI state unchecked.
describe("Web app catalog: where an app came from", () => {
  it("keeps the gateway's origin when it is one of the three, and drops anything else", async () => {
    const row = (slug: string, extra: Record<string, unknown>) => ({ name: slug, path: `/files/apps/${slug}/index.html`, slug, ...extra });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json([
      row("notes", { origin: "system", author: "system" }),
      row("folio", { origin: "store", author: "Matrix OS" }),
      row("budget", { origin: "owner" }),
      // A gateway from before the field, and values no gateway sends.
      row("legacy", { author: "system" }),
      row("odd", { origin: "publisher" }),
      row("odder", { origin: { kind: "store" } }),
    ]));

    const apps = await listApps();
    expect(apps.map(app => [app.slug, app.origin])).toEqual([["notes", "system"], ["folio", "store"], ["budget", "owner"], ["legacy", undefined], ["odd", undefined], ["odder", undefined]]);
    expect(apps.filter(app => "origin" in app && app.origin === undefined)).toEqual([]);
    // The author text is still passed on for a gateway that sends no origin.
    expect(apps[3]?.author).toBe("system");
  });
});
