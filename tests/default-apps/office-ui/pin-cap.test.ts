import { describe, expect, it } from "vitest";
import { OFFICE_HOME_MAX_PINNED as CONTRACT_CAP } from "../../../packages/contracts/src/office-home";
import { OFFICE_HOME_MAX_PINNED as APP_CAP } from "../../../home/apps/_shared/office-ui/home/office-home-client";

describe("office home pin cap", () => {
  // Fault: the apps (bundled without the contracts package) tell owners a different cap than the gateway enforces.
  it("matches between the apps and the gateway contract", () => {
    expect(APP_CAP).toBe(CONTRACT_CAP);
  });
});
