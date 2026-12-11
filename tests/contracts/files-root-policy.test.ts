import { expect, it } from "vitest";
import { defaultFilesExclusions } from "@matrix-os/contracts";
import { defaultFilesExclusions as gatewayExclusions } from "../../packages/gateway/src/files-root.js";

it("exports the Files exclusion policy without requiring a gateway import", () => {
  expect(defaultFilesExclusions).toBe(gatewayExclusions);
  expect(defaultFilesExclusions("darwin")).toEqual(expect.arrayContaining([".ssh", ".config/matrix-node", "Library"]));
  expect(defaultFilesExclusions("linux")).not.toContain("Library");
  expect(defaultFilesExclusions("win32")).toContain("AppData/Roaming/Microsoft/Protect");
});
