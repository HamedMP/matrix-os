import { describe, expect, it } from "vitest";
import { MatrixComputerLabelSchema } from "../../../packages/contracts/src/index.js";
import { storeComputerName } from "../../../packages/gateway/src/store/computer-name.js";

describe("the computer name the Store shows (copy pass P1: never the internal handle)", () => {
  it("names the primary runtime 'Main Computer', like the Studio sidebar, not its handle", () => {
    const env = { MATRIX_HANDLE: "studio-dev" } as NodeJS.ProcessEnv;
    expect(storeComputerName(env)).toBe("Main Computer");
    expect(storeComputerName({ ...env, MATRIX_RUNTIME_SLOT: "primary" })).toBe("Main Computer");
  });

  it("names any other runtime slot 'Additional Computer'", () => {
    expect(storeComputerName({ MATRIX_HANDLE: "hamed", MATRIX_RUNTIME_SLOT: "s2" } as NodeJS.ProcessEnv)).toBe("Additional Computer");
  });

  it("only ever returns one of the platform's computer labels", () => {
    for (const slot of [undefined, "primary", "s2", "preview-1", "", "x".repeat(200)]) {
      const name = storeComputerName({ MATRIX_HANDLE: "studio-dev", ...(slot === undefined ? {} : { MATRIX_RUNTIME_SLOT: slot }) } as NodeJS.ProcessEnv);
      expect(MatrixComputerLabelSchema.safeParse(name).success).toBe(true);
      expect(name).not.toContain("studio-dev");
    }
  });
});
