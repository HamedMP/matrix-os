// Outcome (WS-9 L7.1 New folder, t1jb): an action outside the right panel can read the active tab's project (id, slug)
// from the hosts' active context, the same identity the right panel gets, and hears when only the project changes.
// Faults detected: a project switch within the same tab and computer not notifying subscribers (the action would
// create in the previous project's folder); an equal project re-notifying on every host render.
import { describe, expect, it, vi } from "vitest";
import { getActiveContext, setActiveContext, subscribeActiveContext } from "@matrix-os/ui/studio";

describe("active context project", () => {
  it("carries the project, notifies when only the project changes, and not for an equal one", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeActiveContext(listener);
    setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "w1", project: { id: "proj_a", slug: "site" } });
    expect(getActiveContext().project).toEqual({ id: "proj_a", slug: "site" });
    const calls = listener.mock.calls.length;
    setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "w1", project: { id: "proj_a", slug: "site" } });
    expect(listener.mock.calls.length).toBe(calls);
    setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "w1", project: { id: "proj_b", slug: "docs" } });
    expect(listener.mock.calls.length).toBe(calls + 1);
    expect(getActiveContext().project).toEqual({ id: "proj_b", slug: "docs" });
    setActiveContext({ computerId: "computer:primary", projectId: null, tabId: "w1", project: null });
    expect(getActiveContext().project).toBeNull();
    unsubscribe();
  });
});
