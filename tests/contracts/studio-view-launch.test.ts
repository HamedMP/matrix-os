// Outcome: Studio hosts open only views they can render and that the view list allows (WS-2 launch gate).
// Faults detected: an unregistered or third-party view id opening by path; a killed, crashed or disabled
// view opening; the fallback being anything but Studio.
import { describe, expect, it } from "vitest";
import { resolveStudioViewLaunch } from "@matrix-os/contracts/studio";

describe("resolveStudioViewLaunch", () => {
  it("opens the built-in views", () => {
    for (const id of ["desktop", "canvas", "studio"]) expect(resolveStudioViewLaunch(null, id)).toEqual({ id, refused: null });
  });

  it("refuses unregistered, third-party and malformed ids, falling back to Studio", () => {
    for (const requested of ["evil-view", "../desktop", "views/acme/index.html", "", null, 42, { id: "desktop" }]) {
      expect(resolveStudioViewLaunch(null, requested)).toEqual({ id: "studio", refused: "missing" });
    }
  });

  it("refuses views the list marks killed, crashed, disabled or does not list", () => {
    const list = (state: string, enabled = true) => ({ items: [{ id: "canvas", state, enabled }, { id: "studio", state: "ready" }] });
    expect(resolveStudioViewLaunch(list("killed"), "canvas")).toEqual({ id: "studio", refused: "killed" });
    expect(resolveStudioViewLaunch(list("crashed"), "canvas")).toEqual({ id: "studio", refused: "crashed" });
    expect(resolveStudioViewLaunch(list("ready", false), "canvas")).toEqual({ id: "studio", refused: "disabled" });
    expect(resolveStudioViewLaunch(list("ready"), "desktop")).toEqual({ id: "studio", refused: "missing" });
    expect(resolveStudioViewLaunch(list("ready"), "canvas")).toEqual({ id: "canvas", refused: null });
  });
});
