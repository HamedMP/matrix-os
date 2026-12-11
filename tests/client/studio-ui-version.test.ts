import { describe, expect, it, vi } from "vitest";
import { createMatrixClient } from "../../packages/client/src/client.js";
import { defaultUiConfig } from "../../packages/contracts/src/studio/ui-config.js";

const v1 = { ...defaultUiConfig("sidebar"), revision: 14 };
const v2 = {
  ...v1,
  version: 2,
  sections: [{ kind: "pinned" }, { kind: "custom", id: "deploys", title: "Deploys", filter: { titleContains: "deploy" } }],
  density: "compact",
  style: { spaceMark: "star" },
  layout: { split: 60 },
};

function clientWith(result: unknown) {
  const call = vi.fn(async () => result);
  const client = createMatrixClient({
    platformUrl: "https://matrix.test",
    auth: { kind: "cookie" },
    platformTransport: { call },
  });
  return { ui: client.studio.ui, call };
}

describe("studio.ui sidebar version selection", () => {
  it("keeps the existing request and exact sidebar v1 response by default", async () => {
    const { ui, call } = clientWith(v1);
    await expect(ui.get({ surface: "sidebar" })).resolves.toEqual(v1);
    expect(call.mock.calls).toEqual([["studio.ui.get", { surface: "sidebar" }, undefined]]);
  });

  it("passes the explicit opt-in to get, patch, undo and reset on the same platform transport", async () => {
    const { ui, call } = clientWith(v2);
    const selector = { surface: "sidebar", sidebarConfigVersion: 2 } as const;
    const expected = { ...selector, baseRevision: 14 };
    const patch = { sections: v2.sections };
    await expect(ui.get(selector)).resolves.toEqual(v2);
    await expect(ui.patch({ ...expected, patch })).resolves.toEqual(v2);
    await expect(ui.undo(expected)).resolves.toEqual(v2);
    await expect(ui.reset(expected)).resolves.toEqual(v2);
    expect(call.mock.calls).toEqual([
      ["studio.ui.get", selector, undefined],
      ["studio.ui.patch", { ...expected, patch }, undefined],
      ["studio.ui.undo", expected, undefined],
      ["studio.ui.reset", expected, undefined],
    ]);
  });

  it("refuses the wrong response version or surface even when it matches another public variant", async () => {
    await expect(clientWith(v1).ui.get({ surface: "sidebar", sidebarConfigVersion: 2 })).rejects.toMatchObject({ code: "unavailable" });
    await expect(clientWith(v2).ui.get({ surface: "sidebar" })).rejects.toMatchObject({ code: "unavailable" });
    await expect(clientWith(defaultUiConfig("rail")).ui.get({ surface: "sidebar" })).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each([
    { surface: "rail", sidebarConfigVersion: 2 },
    { surface: "sidebar", sidebarConfigVersion: 1 },
    { surface: "sidebar", owner: "other-owner", sidebarConfigVersion: 2 },
  ])("rejects an invalid selector before transport ($surface)", async (input) => {
    const { ui, call } = clientWith(v2);
    await expect(ui.get(input as never)).rejects.toMatchObject({ code: "invalid_request" });
    expect(call).not.toHaveBeenCalled();
  });
});
