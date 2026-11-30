import { describe, expect, it } from "vitest";
import { getService, getServiceByPipedreamApp } from "../../packages/gateway/src/integrations/registry.js";

describe("the Figma catalog cutover", () => {
  it("routes the existing service ID through the Matrix-owned connector", () => {
    expect(getService("figma")).toMatchObject({
      connectorKind: "managed_oauth",
      actions: {
        get_file: { risk: "read" }, get_nodes: { risk: "read" },
        list_comments: { risk: "read" }, post_comment: { risk: "write" },
      },
    });
    expect(getServiceByPipedreamApp("figma")).toBeUndefined();
  });
});
